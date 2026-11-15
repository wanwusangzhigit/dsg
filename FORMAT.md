# FORMAT.md — `.gsb` 格式（本项目实现版）

本文是 agents.md 第 14 章要求的交付物：**`.gsb` 的完整字节级说明**。它描述的是
**`src/io/gsb/` 今天真实读写出来的字节**，而不是规范草案。与 agents.md 第 8 章的关系是：

- 第 8 章给的一切**一字不改**：字段顺序、宽度、语义、枚举编号全部照搬；
- 本项目补的东西一律排在**尾部**，并在本文中标出来由哪一节裁决（依据 ARCHITECTURE.md 第 7 章）；
- 第 8 章没规定、而实现必须规定的（对齐填充算不算进 CRC、未知 `type` 怎么办、`null` 区间怎么编码…），
  本文给出唯一口径，并在第 24 节列出还没落地的部分。

标记法（贯穿全文）：

| 标记 | 含义 |
|---|---|
| `≡8.x` | agents.md 既有字段，字节位置与宽度都未改动 |
| `＋追加` | 本项目新增字段，只出现在尾部；旧文件里没有它 |
| `◇推导` | 由内容算出的值，不做第二份记录（见第 4 节） |
| `▣缓存` | 写出但与定义同源、读入即丢（见第 17 节） |

实现位置：

| 模块 | 职责 |
|---|---|
| `src/io/gsb/bytes.ts` | 小端定宽读写、STR、饱和写入、粘性错误 |
| `src/io/gsb/utf8.ts` | UTF-8 编解码（无 `TextEncoder` 依赖，见第 6 节） |
| `src/io/gsb/crc32.ts` | CRC32（第 5 节） |
| `src/io/gsb/frame.ts` | 文件头 + chunk 框架（第 2、3、4 节） |
| `src/io/gsb/chunks.ts` | META / DOCS / VIEW / PAGE（第 7–9 节） |
| `src/io/gsb/record.ts` | OBJECT 记录 + STYLE（第 10–12 节） |
| `src/io/gsb/payload.ts` | 58 个类型的 payload（第 13 节） |
| `src/io/gsb/expr.ts` | RPN 字节（第 14 节） |
| `src/io/gsb/model.ts` | 文档模型、默认值、`classifyType` |
| `src/io/gsb/fault.ts` | `Fault` / `ReadReport`（第 19 节） |
| `src/io/gsb/doc.ts` | `read()` / `write()`：文档级装配与容错 |
| `src/io/gsb/link.ts` | `PageRecord ↔ Scene`（第 18 节） |

---

## 1. 总览

```
┌─ 文件头 32 字节（第 2 节）
│   magic "GSKB" · version_major=1 · version_minor=1 · flags◇ · chunk_count◇
│   · total_size◇ · payload_crc32◇ · reserved=0
└─ chunk 序列（第 3 节）：重复 chunk_count 次
      type 4×ASCII · length u32 · payload[length] · 0 填充[(4-length%4)%4]
```

写出的 chunk 顺序固定（第 20 节）：`META` → `DOCS` → `PAGE`×n → 未解释的 chunk → `ENDC`。

- **字节序**：所有多字节整数与浮点为小端（LE）。
- **对齐**：每个 chunk 的**框架**从 4 字节边界开始，`length` 之后的 payload 用 0 补齐到 4 的倍数。
  对齐只作用于 chunk 之间：**chunk 内部的字段紧凑排列，没有任何内部填充**（`VIEW` 恰好 29 字节就是证据）。
- **数值类型**：`u8/u16/u32/i32/u64/i64/f32/f64` 记法即字节宽度；`STR` 见第 6 节。
- **字符串**一律 UTF-8，无 BOM、无结尾 0。

## 2. 文件头（32 字节，`≡8.1`）

| 偏移 | 字段 | 宽度 | 值 / 含义 |
|---|---|---|---|
| 0 | `magic` | 4 | `47 53 4B 42` = `"GSKB"` |
| 4 | `version_major` | u16 | `1`。不同即**拒读**（`version_major`，硬错误） |
| 6 | `version_minor` | u16 | 本项目当前 `1`（M5-E2 的 `DOCS.default_decimals` 落地，见下）。更高 → 照读 + `minor_ahead` 警告 |
| 8 | `flags` | u32 | ◇ chunk 存在性位图（第 4 节）；bit4–31 保留写 0 |
| 12 | `chunk_count` | u32 | ◇ chunk 总数，**含 `ENDC`** |
| 16 | `total_size` | u64 | ◇ 整个文件字节数（头 + chunk 区，含填充） |
| 24 | `payload_crc32` | u32 | ◇ chunk 区 CRC32（第 5 节） |
| 28 | `reserved` | u32 | 写 0；读非 0 → `reserved_nonzero` 警告，不改数据 |

`version_minor` 为什么从 0 升到 1：第 7 章的扩展一律做成「payload 尾部追加」，旧读取器按 `payload_len`
跳过多余字节即可照读，所以那些扩展既不需要 bump major、也没到需要 bump minor 的程度。
**M5-E2 的 `DOCS.default_decimals` 是第一个必须让文件头如实声明的追加**：旧读取器（minor 0）虽能跳过
这一字节，却在「打开再另存为」时把 `decodeDocs` 的 `u8Or(2)` 默认值写回去——那一格小数位就此丢失。
文件头带着 `minor=1` 才能让旧实现报 `minor_ahead` 而不是静默降级（第 20 节第 4 条、第 21 节的诚实记录）。
以后每落地一批追加字段或新 chunk 类型（`IMGS` / `TOLS` 等）再 +1；`version_major` 始终不动。

`total_size` 是 u64：JS 侧用 `bigint` 读写，格式层不做近似；读取时发现它超出安全整数范围记 `total_size_overflow`，
仍继续按实际字节数解析。

## 3. chunk 框架（`≡8.2` / `≡8.3`）

每个 chunk：`type(4 ASCII) + length(u32) + payload[length] + pad`，`pad = (4 - length % 4) % 4`，填充字节写 0。

`length` **不含填充**。这一点必须由两端同时固定：写入端不排除尾部零（CRC 覆盖填充，第 5 节），
读取端按 `length` 取 payload、再按 `padOf(length)` 跳过填充。

已定义的 chunk 类型（`≡8.3`）：`META`（必须，且必须是第一个）、`DOCS`、`PAGE`（至少一个）、`TOLS`、`IMGS`、`THMB`、`HIST`、`ENDC`。

读取端的行走规则（`parseFrame`）：

1. `while (已收集 < chunk_count)`：不足 8 字节可放框架 → `framing_broken`，停止，已收集的部分照常返回。
2. `length` 之后的 payload 放不下 → `framing_broken` + `chunk_overrun`，同样停止并降级。
3. 填充不完整只发生在文件末尾：**不算断裂**，游标直接跳到结尾（截断的最后一个 chunk 仍能解析）。
4. 收到 `ENDC` 即结束，此后即便 `chunk_count` 还有余额也不再读取——不把尾部垃圾当数据。
5. 走完了但条数与声明不符 → `chunk_count_mismatch` 警告。

**未知 chunk 类型**：8.3 要求「跳过，不得报错」。本项目把它加强为**逐字节保留**（`GsbDocument.opaque`，
第 18 节），重新保存时原样回盘。丢掉一个 chunk 与丢掉一个对象是同一性质的数据损失，代价只是几行代码。

## 4. 四个推导值（`◇`）

一条规则：**能由内容算出来的数，绝不做第二份记录**，否则两个数会各说各话（ARCHITECTURE 第 9 节 #30）。

| 位置 | 字段 | 推导方式 |
|---|---|---|
| 头 | `flags` | `deriveFlags`：出现过 `THMB`/`HIST`/`IMGS`/`TOLS` → bit0/1/2/3 |
| 头 | `chunk_count` | chunk 数组长度（含 `ENDC`） |
| 头 | `total_size` | 32 + chunk 区字节数（含填充） |
| 头 | `payload_crc32` | 第 5 节 |
| DOCS | `page_count` | `write()` 用 `pages.length` 覆写 |
| ITERATION | `image_count` | `= initial_count`（第 13 节⑤） |

`flags` 与 `chunk_count` 是**合法但可疑**的信号：读入时不符只警告（`flags_mismatch`），
因为 chunk 内容才是真值；写出时一律按内容重算，所以「打开 → 另存为」必然把它们改对。

## 5. CRC32（`≡8.8`，`crc32.ts`）

- 参数：多项式 `0xEDB88320`（反射）、初值 `0xFFFFFFFF`、输出取反 —— 与 zlib / PNG / gzip 的 CRC-32 同一条口径，
  因此不必自证正确性。**手写字典实现，零依赖**（第 12 章要求全离线）。
- **覆盖范围**：chunk 序列的**全部字节，含对齐填充，不含 32 字节文件头**。
  8.8 只说了「不含文件头」，是否含填充必须固定一个口径；选「含填充」让写入端不必排除尾部零，
  而读取端 CRC 覆盖到的正是它接下来要解析的全部字节。
- **校验失败不是拒读理由**：不匹配 → 警告 `crc_mismatch`，随后照常逐 chunk 解析（8.8 的宽松模式）。
  一个字节写坏就拒开整个文件是不宽容的；CRC 的定位价值是「告诉用户这份文件可疑」，不是「门」。
- CRC 只到 chunk 区，所以**文件头自身坏了**（magic / major / 长度不足）就是那三个硬错误（第 19 节）。

## 6. STR 与 UTF-8（`≡8.6`，`utf8.ts`）

```
STR:  length u32（UTF-8 字节数）· byte[length]     // 不含结尾 0；空串 length = 0
```

编解码是自己实现的（`utf8.ts`），因为工具链没有 `@types/node`，且渲染层将来可能在 worker 里跑：口径固定，
不依赖宿主提供的编码器。

- **解码**：遵循 WHATWG 的「每个坏序列一个 U+FFFD」规则——过长编码、截断序列、孤立 continuation 字节、
  超范围码位各替换一次，不抛不中断。
- **编码**：孤立代理（lone surrogate）写成 `U+FFFD`。JS 字符串里它可以存在，而 UTF-8 无法表示它；
  与其产生非法字节序列，不如留下一个可见的替换符。
- 读取端 `str()` 若 `length` 越过本段末尾 → 粘性错误 `str_overrun`，返回空串，由调用方决定后果
  （OBJECT 记录里是 `object_overrun {field:'label'}`，见第 10 节）。

## 7. META（`≡8.4`，必须且只解释第一个）

| 字段 | 宽度 | 说明 |
|---|---|---|
| `title` | STR | 文档标题 |
| `author` | STR | 作者 |
| `created_at` | i64 | Unix 毫秒 |
| `modified_at` | i64 | Unix 毫秒 |
| `app_version` | STR | 写出版本号，默认 `0.0.1` |

固定开销 28 字节 + 三个字符串的 UTF-8 字节数。**必须是第一个 chunk**，否则 `meta_not_first` 警告。
`i64` 读回 JS number：超出安全整数就贴 `±MAX_SAFE_INTEGER`（宁可显示一个离谱的时间，也不要 NaN）。
第二个及以后的 `META` → `duplicate_meta` 警告 + 进 `opaque`（不丢）。缺 `META` → fault `meta_missing` + 用默认值继续。

## 8. DOCS（`≡8.4`，只解释第一个）

| 字段 | 宽度 | 取值 |
|---|---|---|
| `default_unit` | u8 | 0=cm 1=px 2=无单位 |
| `angle_unit` | u8 | 0=度 1=弧度 |
| `default_font` | STR | 默认 `sans-serif` |
| `default_font_size` | f32 | 默认 12 |
| `snap_enabled` | u8 | 0/1 |
| `snap_to_grid` | u8 | 0/1 |
| `snap_to_object` | u8 | 0/1 |
| `grid_spacing` | f64 | 默认 10 |
| `page_count` | u32 | ◇ 推导（第 4 节） |
| `＋ default_decimals` | u8 | 新建度量的默认小数位，默认 2。`u8Or(2)` 读：旧文件缺这一字节按 2 处理，不算损坏（minor=1） |

固定开销 **26 字节 + `default_font` 的 UTF-8 字节数**（minor=0 时是 25）。`u8` 的 0/1 字段按「非零即真」读，不做越界校验（显示层，第 15 节）。

`angle_unit` 是 **MEASURE_ANGLE 追加字段的缺省口径**（第 13 节）。这带来一个读序要求：
8.3 只规定 META 在最前，**没保证 DOCS 排在 PAGE 之前**，所以 `read()` 先扫一遍 chunk 拿到 `angle_unit`
再解页面（两趟扫描）。单趟按序解会让「DOCS 排在后面」的文件里所有角度度量悄悄换成度。
`angle_unit` 越界 → `docs_angle_unit_bad` 警告并按度处理，不废掉整个 DOCS。

## 9. PAGE 与 VIEW（`≡8.4`）

```
PAGE:  page_id u32 · name STR · flags u32 · view VIEW · object_count u32 · objects OBJECT[object_count]
```

| 字段 | 宽度 | 说明 |
|---|---|---|
| `page_id` | u32 | 页号 |
| `name` | STR | 页名 |
| `flags` | u32 | bit0=显示网格 bit1=显示坐标轴 bit2=锁定（显示层，不校验） |
| `view` | 29 | 见下 |
| `object_count` | u32 | 记录条数；也是 PAGE 截断时的判据 |

```
VIEW（29 字节，无内部填充）:
  scale f64 · origin_x f64 · origin_y f64 · grid_mode u8（0=无 1=方形 2=三角 3=极坐标）· bg_color u32 RGBA
```

PAGE 头 = 45 字节 + `name` 的 UTF-8 字节数。对象的**排列顺序在格式里无语义**：
写出沿用原页顺序（便于人读 diff），交互新建的对象追加在页尾且按拓扑序（父在前），因此文件里的 id 不保证单调。
`Scene.loadObjects` 按依赖排序装回，顺序差异不影响几何结果（ARCHITECTURE 第 5.2 节）。

**截断**：`object_count` 声明 30 条而字节只够 12 条时，保留已读到的 12 条并停下，
把停下那条记录的 fault（`object_overrun` / `payload_overrun` / `id_out_of_range` 之一）补上
`pageId` 与 `missing = 声明 − 实读` 记进报告，外加警告 `page_truncated`。不整页作废。
PAGE **自身头部**读穿是另一回事：那时连对象数组的起点都找不到，整页作废（fault `truncated {chunk:"PAGE"}`）。

## 10. OBJECT 记录（`≡8.4`）

```
id            u32      页内 id，从 1 起，永不复用（3.2）
type          u16      3.5 枚举，编号即字节值
flags         u16      第 12 节
parent_count  u16
parent_ids    u32[parent_count]
label         STR      可为空
style         STYLE    第 11 节
payload_len   u32
payload       u8[payload_len]
```

字段宽度（记录头，不含 payload）：

```
10 + 4·parent_count + (4 + label字节) + (40 + style.font_name字节) + 4
```

最小记录 = 58 字节（无父、空标签、默认样式、空 payload）；带 16 字节 payload 的自由点 = 74 字节。

**记录没有总长前缀**（8.4 如此，本项目也如此）。这是格式最重要的一条演进边界：

- 游标能推到 `payload_len`，靠的是「定宽字段 + STR 长度前缀」逐个相加；
- 所以**头部与 STYLE 的宽度和顺序永远不能再改**，中间插一个字段会把后面所有字段整体挪位，
  新旧文件无法共存（`payload_len` 也救不回来，因为根本找不到它）；
- 将来加字段只有三条路：payload 尾部追加（`payload_len` 定界，旧读者 `drain()` 掉多余字节）、
  占用 8.5 的保留 flag 位（bit6–15）、另立一个新 chunk 类型。

读取端逐字段推进，任何越界都是真损坏 → fault `object_overrun {field, reading}`，
`field ∈ {id, head, parent_i, label, style, payload_len}`。因为无法定位下一条记录的边界，
**该页在此停下**（保留之前的记录）。`id < 1` 同样停下（`id_out_of_range`）：3.2 规定 0 永远不是合法 id。

`payload_len` 越过本记录可用字节 → fault `payload_overrun {id, need, have}`，同样停下。
反过来，`payload_len` 比实际解析长度**大**是合法的（前向兼容，第 13 节）；**小**才是损坏。

## 11. STYLE（40 字节 + `font_name` 字节，`≡8.4`）

| 字段 | 宽度 | 取值 |
|---|---|---|
| `stroke_color` | u32 RGBA | 默认 `0x000000ff` |
| `fill_color` | u32 RGBA | 默认 `0x00000000`（全透明） |
| `line_width` | f32 | 默认 1 |
| `line_style` | u8 | 0=实线 1=虚线 2=点线 3=点划线 |
| `point_style` | u8 | 0=实心圆 1=空心圆 2=方块 3=叉 |
| `point_size` | f32 | 默认 3 |
| `font_name` | STR | **空 = 用 `DOCS.default_font`** |
| `font_size` | f32 | 默认 12 |
| `font_flags` | u8 | bit0=粗体 bit1=斜体 bit2=下划线 |
| `label_visible` | u8 | 0/1，默认 1 |
| `label_offset_x/y` | f32,f32 | 默认 (6, −6) |
| `z_order` | i32 | 默认 0 |

「默认」指 `defaultStyle()` 写出的值，不是「读不到时的补值」——STYLE 定宽，读不到就是记录坏了（第 10 节）。
三个颜色、字号、`z_order` 都是显示层，**不做越界校验**（第 15 节）。f32 字段读回即 f32 精度，二次写出逐位一致。

## 12. OBJECT.flags（`≡8.5`）

| 位 | 含义 | 本项目 |
|---|---|---|
| 0 | visible | 写 |
| 1 | locked | 写（M4 起由 UI 设置） |
| 2 | traced（拖拽残影） | 写 |
| 3 | selected | 读入保留，**M4 载入后即清除**（保存时通常清 0，仅为调试） |
| 4 | is_label_attached | 写 |
| 5 | 由自定义工具生成 | 预留，随 TOLS 落地 |
| 6–15 | 保留 | **写必须为 0**；读出非 0 → 警告 `object_flags_reserved`，不改数据 |

保留位的读法是「只报不改」：非零意味着文件出自更新的版本，把它抹掉就违反了「不静默丢数据」。

## 13. 各类型的 payload

58 个类型已有求值器，因此有编解码；其余 3.5 编号（`TEXT` `LABEL` `IMAGE` `ACTION_BUTTON`
`CUSTOM_TOOL_INSTANCE` `COORD_SYSTEM` `GRID`）本项目**尚未实现**，它们的记录走 `foreign`（第 18 节），
8.4 给过的字节定义原样记在第 24 节，落地时不必重新设计。

**通则**

1. 空 payload 的类型写 `payload_len = 0`；读取时若有尾部字节一律 `drain()`（第 21 节）。
2. `＋追加` 字段读不到时用下表「旧文件缺省」补齐——**这是合法情形，不是损坏**，
   所以字节层的 `*Or` 系列（`u8Or/f64Or/…`）在不剩字节时不记错误。
   由此得到一条诊断口径：**「8.4 既有字段读不出来」永远等于字节流损坏；「尾部读不出来」永远等于旧文件**。
3. `MEASURE_*` 的 `unit_override`、`PARAMETER` 的 `animated/anim_speed` **内核不读**：
   序列化层原样搬运（`PayloadExtras`），消费者是渲染层与动画驱动。这条口径让 M4/M5 落地时不必改格式。

**逐类型表**（宽度不含 STR 变长部分时用 `+` 表示另加）

| type | 编号 | payload 字段（按字节顺序） | 字节数 |
|---|---|---|---|
| `FREE_POINT` | 0x0001 | `≡ x f64, y f64` | 16 |
| `POINT_ON_PATH` | 0x0002 | `≡ t f64`（0..1，圆上映射到 0..2π） | 8 |
| `INTERSECTION` | 0x0003 | `≡ branch u16`（`u16Sat` 写） | 2 |
| `MIDPOINT` `PERP_FOOT` | 0x0004 0x0005 | 空 | 0 |
| `SYMMEDIAN_POINT` `ISOGONAL_CONJUGATE` `ORTHOCENTER` `INCENTER` `CIRCUMCENTER` | 0x0006–0a | 空（M7 专业构造：几何完全由 parents 决定，公式在 `core/geometry/triangle.ts`） | 0 |
| `SEGMENT` `RAY` `LINE` `VECTOR` | 0x0010–13 | 空 | 0 |
| `PERPENDICULAR` `PARALLEL` | 0x0020–21 | 空 | 0 |
| `ANGLE_BISECTOR` | 0x0022 | `＋ branch u16`（两线形式选哪一支，见 13.4；`u16Or(0)` 读旧文件） | 2 |
| `SYMMEDIAN` | 0x0023 | 空（M7 陪位中线，输出一条无限直线；顶点是 parents[0]） | 0 |
| `CENTROID` `EXCENTER` `GERGONNE_POINT` `NAGEL_POINT` `HARMONIC_CONJUGATE` `INVERSE_POINT` `SPIRAL_CENTER` | 0x0014–1a | 空（M8 三角形心 / 调和共轭 / 反演 / 螺旋相似中心） | 0 |
| `EULER_LINE` `SIMSON_LINE` `RADICAL_AXIS` `POLAR_LINE` | 0x0024–27 | 空（M8 四条专业线） | 0 |
| `CIRCUMCIRCLE` `INCIRCLE` `NINE_POINT_CIRCLE` | 0x0033–35 | 空（M8 三个三角形圆） | 0 |
| `BROCARD_FIRST` `BROCARD_SECOND` | 0x001b–1c | 空（M8b 两个 Brocard 点，互为等角共轭） | 0 |
| `EXCIRCLE` | 0x0036 | 空（M8b 旁切圆，parents[0] 为所对顶点，轮换得另两个） | 0 |
| `CIRCLE_CP` `CIRCLE_CR` `CIRCLE_3P` | 0x0030–32 | 空 | 0 |
| `ARC_ON_CIRCLE` | 0x0040 | `≡ t0 f64, t1 f64` | 16 |
| `ARC_3P` | 0x0041 | 空（方向由 parents 顺序，见 13.4） | 0 |
| `POLYGON` `POLYGON_INTERIOR` `CIRCLE_INTERIOR` `SECTOR_INTERIOR` `BOW_INTERIOR` | 0x0050–54 | 空（弓形与扇形共用一条父弧，见 13.4） | 0 |
| `LOCUS` | 0x0060 | 见 13.2 | 24 + 16·n₀ + 2 + Σ(4+16·nᵢ) |
| `MEASURE_*`（7 种非角度） | 0x0070–77 | `≡ decimals u8`（`u8Sat`）· `≡ unit_override STR` · `＋ anchor f64[2]` | 17 + STR |
| `MEASURE_ANGLE` | 0x0072 | 上行 + `＋ angle_unit u8` · `＋ full_circle u8` | 19 + STR |
| `CALCULATION` | 0x0080 | `≡ decimals u8` · `≡ expr_len u32` · `≡ expr[expr_len]` · `＋ anchor f64[2]` · `＋ angle_unit u8` | 22 + expr_len |
| `PARAMETER` | 0x0081 | `≡ value min max step f64` · `≡ animated u8` · `≡ anim_speed f64` · `＋ decimals u8` · `＋ anchor f64[2]` | 58 |
| `TRANSFORM_IMAGE` | 0x00B0 | `≡ transform_type u8` · `≡▣ matrix f64[6]` · `＋ dx dy f64` · `＋ value f64` · `＋ center f64[2]` | 89（定长） |
| `ITERATION` | 0x00C0 | `≡ depth u32` · `≡ depth_source u32` · `≡ initial_count u32` · `≡◇ image_count u32` | 16 |

`MEASURE_*` 的 7 种非角度 = `MEASURE_LENGTH / DISTANCE / AREA / PERIMETER / COORD / SLOPE / RATIO`。

**追加字段与旧文件缺省（汇总）**

| 字段 | 所属 | 旧文件缺失时 | 依据 |
|---|---|---|---|
| `anchor` | 全部 `MEASURE_*`、`CALCULATION`、`PARAMETER` | `(0, 0)`，UI 首次放置时给落点 | ARCHITECTURE 7.3 / 7.6 |
| `angle_unit` | `MEASURE_ANGLE` | 取 `DOCS.angle_unit`（越界按度） | 7.3 |
| `full_circle` | `MEASURE_ANGLE` | `0` = [0°, 180°] | 7.3 |
| `angle_unit` | `CALCULATION` | `0` = 度 | 7.6 |
| `decimals` | `PARAMETER` | `2` | 7.6 |
| `dx dy value center` | `TRANSFORM_IMAGE` | `0 / 0 / 0 / (0,0)` | 7.5 |
| `cached_curve_count` 及其块 | `LOCUS` | `0` 条（只画第一条曲线） | 7.7③ |
| `branch` | `ANGLE_BISECTOR` | `0`（三点形式不读它；两线形式取 d1+d2 那一支） | 7.1 / 13.4 |
| `＋ default_decimals` | `DOCS` | `2` 位（M5-E2，minor=1） | ARCHITECTURE M4-F 遗留第 2 条 |

注意 `MEASURE_ANGLE` 的 `angle_unit` 恒写：文件里它永远存在，「旧文件缺省取 DOCS」只在**读旧文件**时生效。
往返测试因此必须显式给出 `angleUnit`——缺省构造的 `params` 里没有这个键，读回来有，二者不可能 `toEqual`。

**13.2 `LOCUS`**

```
≡  sample_count u32            （u32Sat 写）
≡  t_min f64, t_max f64        ＋哨兵：-INF / +INF 表示「未指定」（见 13.3④）
≡▣ cached_polyline_len u32, cached_polyline f64[2*len]    // 只写第一条曲线；无缓存写 0
＋ cached_curve_count u16                                 // 其余曲线条数
＋ { len u32, pts f64[2*len] } × cached_curve_count
```

定义是 `parents + sample_count + t_min + t_max`；折线全部是缓存（第 17 节）。
多分支边界（上下包络 + 成员圆弧，胶囊形是 4 条）装不进 8.4 的单条折线，于是按上表追加，
**旧读者只读第一条仍能画出（不完整的）轨迹**，不会因为长度对不上而报废对象。

**13.3 编码裁决（数值口径）**

- ① `t_min = -Infinity` / `t_max = +Infinity` 即内核的 `null`（用宿主整个定义域）。选 ±INF 而不是 0/0 或某个哨兵小值，
  因为 f64 的无穷是精确编码、永不可能与真实参数混淆。**翻译责任在读取器**：解码器必须先把 ±INF 换成 `null` 再交给
  `Params`——带着 INF 进内核会被当成真实的无界区间求值并报 `locus_domain_unbounded`，
  那与「你没给区间」是两条不同的规则。
- ② `image_count` 是推导值 `= initial_count`（`ITERATION.parents` 的两个集合按下标一一对应，只有等长映射才能自反馈）。
  读回 `image_count !== initial_count` → fault `iteration_counts_mismatch`，对象降级 `foreign(bad_payload)`；
  **不取较小者**，那种猜测会让下一级覆写到错误的初象上。
- ③ `depth_source = 0` 表示用常数 `depth`；非 0 是**页内对象 id**，格式层不校验它（该 id 必须是本对象的最后一个 parent，
  由求值器判 `depth_source_not_parent` / `iteration_depth_not_last_parent`）。

**13.4 角平分线的 `branch`、三点弧的方向、弓形内部**

- `ANGLE_BISECTOR` 的两线形式（2.3）需要 `branch`：两线相交给出两条互相垂直的平分线。
  **M6 已落地**：payload 尾部追加 `branch u16`（`u16Sat` 写、`u16Or(0)` 读），
  `0` = 两条单位方向之和、`1` = 之差，越界值在求值器里按 `invalid_input/bisector_branch` 拒掉而不是夹取；
  三点形式只有一条内角平分线，不读这一格。旧文件的 0 字节 payload 按 `branch = 0` 读，
  三点形式的行为一字未变。8.4 的前向兼容规则保证这一追加不需要 bump major，
  按 `version_minor` 的现行口径（第 2 节）也不需要 bump minor。
- `ARC_3P` 保持空 payload。三点弧的「哪个端点是起点」由 **parents 顺序**决定，载入时按 ARCHITECTURE 第 4 节的
  规范化规则（p2 落在 `start→end` 逆时针扫域内则 `a0=start`，否则交换）重建 `a0/a1`，信息完备，无需隐藏字段。
  UI 要改变弧的方向，正确操作是交换 parents——这与 2.10「自定义工具」的参数顺序语义一致。
- **`BOW_INTERIOR` 0x0054**（2.3 的弓形内部）是 3.5 之外的补号，`parents: [arc]`、**空 payload**：
  它与 `SECTOR_INTERIOR` 共用同一条父弧，区别只在「边界是两条半径还是弦」，因此不占任何字节，
  也不需要给 `ArcGeom` 写第二份定义。内核求值器给回显的 `arc` 打一个 `bow` 标记，
  `MEASURE_AREA` / `MEASURE_PERIMETER`、填充路径与命中区域四处按它分叉（ARCHITECTURE 第 7.4 节）。
  旧读取器遇到这个未知 `type` 编号时按第 18 节的裁决跳过、**保留全部字节**并让依赖者级联缺席，
  所以补号不需要任何格式层改动。

## 14. 表达式序列化（`≡8.7`，`expr.ts`）

```
token_count u16 · token[token_count]
token = opcode u8 + 附加字节
```

| opcode | 名称 | 附加 | 本项目的取值校验 |
|---|---|---|---|
| 0x01 | `PUSH_NUMBER` | f64 | 无（NaN 也允许，见第 16 节） |
| 0x02 | `PUSH_MEASURE` | u32 对象 id | `id < 1` → `id_out_of_range` |
| 0x03 | `PUSH_PARAM` | u32 对象 id | 同上 |
| 0x04 | `PUSH_CONST` | u8 常量 id（0=π 1=e） | `> 1` → `bad_const` |
| 0x05 | `BINOP` | u8 算子 id（`+ - * / ^ mod`） | `> MOD` → `bad_binop` |
| 0x06 | `UNOP` | u8 算子 id（neg abs sqrt sin cos tan asin acos atan ln log exp round floor ceil sgn） | `> SGN` → `bad_unop` |
| 0x07 | `FUNC` | u8 函数 id + u8 参数个数（min max pow atan2 log） | `> LOG` → `bad_func`；`arity` 不符 → `bad_arity` |
| 其他 | — | — | `bad_opcode` |

字节宽度表（`PAYLOAD_WIDTH`）在编码与解码同源，`exprByteLength` 用它算 `expr_len`：

```
exprByteLength = 2 + Σ (1 + 附加宽度)
```

`CALCULATION` 的 `expr_len` 与 `token_count` 因此**彼此冗余**（`expr_len` 可由 token 序列算出）。保留两长度是因为 8.7 与 8.4 各规定了一个，
去掉任何一个都会改动既有字段。冗余是安全的：读取端按 `expr_len` 切出子区间，在里面按 `token_count` 行走，
**多余字节 `drain()` 掉**（未来的 opcode 扩充只会加 token，条数由 `token_count` 决定）。

两个 id 引用（`PUSH_MEASURE` / `PUSH_PARAM`）携带的是**页内对象 id**，不是名字；源文本语法由 ARCHITECTURE 7.6 裁决：
`#<id>` 引用度量、`$<id>` 引用参数。语法只存在于 UI 层，**文件里永远是 id**。
「引用的 id 必须在 `parents` 里」是求值器规则（`expr_ref_not_parent`），格式层不查——一条约束只允许一个口径。

## 15. 枚举校验的分工

判据是**「越界会不会算错几何」**，不是「是不是枚举」。

| 校验（越界 → 对象降级 `foreign`，不进场景） | 只警告（数据照读照写） |
|---|---|
| `transform_type`（≥4）`bad_enum` | `STYLE.line_style` / `point_style` / `font_flags` |
| `angle_unit` / `full_circle`（>1）`bad_enum` | `OBJECT.flags` 保留位 bit6–15 |
| RPN `opcode` / `binop` / `unop` / `func` / `arity` / `const` | 头 `flags` 保留位、`VIEW.grid_mode`、`PAGE.flags` |
| `PUSH_MEASURE` / `PUSH_PARAM` 的 id < 1 | `DOCS.angle_unit` 越界（按度处理并警告） |
| `ITERATION` 两计数不等 | 颜色、字号、`z_order`、`point_size`、`line_width` 的取值 |

理由：左边那些值一旦放进 `Params`，就会伪装成合法定义存进场景，求值时靠 `switch` 的 default 兜住**已经太晚**
（内核的 `evalRpn` / `applyBinOp` 假定 token 是合法枚举成员，它们面对的是 compile 出来的内存对象，而字节流上没有 compile 这一步）。
右边那些越界只可能来自更新的版本，**为一个小数号线型把整个对象丢掉，损失远大于收益**。

## 16. 数值边界：饱和写入、±INF 哨兵、f32 稳定性

**写出与读入的错误口径不对称，且是刻意的**（`bytes.ts` 模块注释）：

- 定宽写入 `u8/u16/u32/i32/f32/f64/raw/str/u64/i64` 对非整数或越界**抛 `RangeError`**：
  这只可能由我们自己的代码传错参数引起，永远不来自文件，测试阶段就该暴露。
  第 12 章禁止的是**求值**抛异常，序列化层不在禁止范围。
- 读取**永不抛**：面对损坏乃至敌意的文件，越界读返回 0 并置**粘性错误**（只记首个损坏点），
  调用方在解析结束时汇总成报告；单个字段的损坏不中断其余对象。

**`*Sat` 饱和写入**（`u8Sat/u16Sat/u32Sat/i32Sat`）：`NaN → 下界`，`±Inf → 对应边界`，其余向零取整后夹进范围。
用它的字段是 `decimals`、`branch`、`sample_count`、`depth`、`initial_count`。

理由分两层：

1. **保存绝不炸**：滑块拖坏、外部导入、未来的字段复用都可能给出离谱数字，写出不该因此抛异常。
2. **饱和不丢定义**（对 `decimals` 是可证明的）：内核对它本来就要夹取
   （`clampDecimals` → `[0, MAX_DECIMALS=15]`），`300` 与 `255` 都夹到 15；
   而若把它们写成 0（绕回）反倒会把「显示 15 位」的对象存成「显示 0 位」。
   `branch` / `sample_count` / `depth` 则不属于「饱和等价」——它们的 u16/u32 上界远高于内核限额
   （`MAX_LOCUS_SAMPLES = 2048`、`MAX_ITER_DEPTH = 12`），饱和后的值读回来照样被判 `limit_exceeded`，
   即「变成无效对象并冻结上一次有效几何」，而不是悄悄换一个能算出来的值。

**f64 写入不拒绝 NaN / ±Infinity**：±INF 是 13.3④ 指定的编码；NaN 只能来自 `params` 本身就是 NaN 的对象，
文件写出的是**定义**，读回来求值失败正是期望行为（3.3 保证 NaN 进不了 `Geometry`）。

**f32 稳定**：STYLE 与 DOCS 的 f32 字段读回即 f32 精度，二次写出逐位一致（往返测试据此断言整个文件字节相等）。

## 17. 缓存字段与定义字段

| 字段 | 类型 | 写出取材 | 读入处理 |
|---|---|---|---|
| `matrix f64[6]` | `TRANSFORM_IMAGE` | 调用**内核同一个** `transformMatrix(v, args.slice(1))`；任一父几何未知即停在第一个 `null`，否则用 `IDENTITY` | `skip(48)`，丢弃 |
| `cached_polyline` 及追加曲线块 | `LOCUS` | `ctx.self` 为 locus 几何时的 `curves`，第一条走 8.4 字段，其余走追加块 | `skip`，丢弃 |

`EncodeCtx = { self: Geometry|null, args: (Geometry|null)[] }` 由 `sceneEncodeCtx(scene)` 提供
（`link.ts`），只服务于这两个类型；不给 ctx 就写恒等矩阵与空折线。

三条纪律：

1. **同源**：缓存值必须由当前定义算出，不另起一套算法。否则「打开 → 另存为」会长出另一套字节。
2. **读入即丢**：真值由 `parents + 定义字段` 重算得到，任何缓存值都可能来自一个已经变了的定义
   （`Scene.loadObjects` 装回后只做一次 `recompute()`，其结果与从零重算逐位相同 —— 3.3）。
3. **允许陈旧**：文件里的缓存可以完全不真实（测试就写全 1 的矩阵与假折线），读回来几何不受影响。
   这也是 `total` 往返测试第 ④ 条能当作「同源」探测器的前提：
   **从读回的场景再写一次，若第二次写出的字节与第一次不同，就说明缓存不是由当前几何推导的。**

`LOCUS` 的 ±INF、`TRANSFORM_IMAGE` 的固定 48 字节矩阵区（**不是**长度前缀数组）都属同一节口径：
矩阵宽度写死是 8.4 的字面规定，因此它不受「记录无总长前缀」的演进限制，但也不许改成变长。

## 18. `foreign` 对象与未知 `type` 的策略

8.9 的前向兼容只覆盖「未知 chunk」与「超长 payload」，**没规定旧读取器遇到未知 `type` 编号时怎么办**
（ARCHITECTURE 7.4 登记的缺口）。裁决：

| `why` | 触发 | 处理 |
|---|---|---|
| `unknown_type` | `type` 不在 3.5 枚举里（未来新增编号） | 记录照常解析，payload **逐字节保留** |
| `not_implemented` | 编号在 3.5 里但求值器未注册（`TEXT` / `IMAGE` / 按钮…） | 同上 |
| `bad_payload` | 已实现类型的定义解不出来（第 15 节的越界、`iteration_counts_mismatch`…） | 同上 |

三种都：不进场景、警告 `foreign_<why>`、**依赖者连带缺席**（由 `Scene.loadObjects` 的「父不在图里」级联给出，
不另遍历一次图）、重新保存时**原样回盘一个字节都不改**。

「已实现」的判据直接取 `EVALUATORS` 注册表，格式层不另立名单——求值器与格式对同一个编号各说一套是最难查的漂移，
M8 补 `TEXT`/`IMAGE` 时这张表会自动跟上（`classifyType`）。

**为什么不「跳过就好」也不要「整页作废」**：跳过并丢字节会让未来的数据被今天的一次「另存为」洗掉；
整页作废的损失远大于一个对象。取中间：对象缺席、字节保留、明确报告。
被丢对象的清单在 `LinkedPage.dropped`（`{pageId, id, why}`），
**不在 `ReadReport` 里**——`read()` 不碰内核，无从知道谁能装进场景，两件事各归各的失败域。

## 19. 读取容错矩阵

`read()` 的返回形状：`FResult<ReadFile>`，`ReadFile = { doc, report, versionMinor }`。

**只有三种硬错误**（`ok: false`，「这东西不是 `.gsb` 或版本不认识」）：
`header_too_short`、`bad_magic`、`version_major`。其余一律**带着报告返回成功**。

`report.faults[]` = `{reason, detail}`，「本该读出来但读不出来」：

| reason | 触发 | detail | 后果 |
|---|---|---|---|
| `meta_missing` / `docs_missing` / `page_missing` | 必需 chunk 缺席 | `{chunks}` | 用默认值继续（DOCS 缺席仍影响 `angle_unit` 缺省） |
| `truncated` / `str_overrun`（chunk 级） | META / DOCS / PAGE 头读穿 | `{chunk, reading}` | 该 chunk 作废，`META_defaulted` / `DOCS_defaulted` / 整页丢失 |
| `object_overrun` | 记录头 / STYLE / label 越界 | `{field, reading, pageId, missing}` | **该页在此停下**，保留已读到的对象 + `page_truncated` |
| `payload_overrun`（记录级） | `payload_len` 超出记录可用字节 | `{id, need, have}` | 同上 |
| `id_out_of_range` | 记录 `id = 0` | `{id}` | 同上 |

注意 `payload_overrun` 有两个爆炸半径：**记录级**（`payload_len` 越界，废掉页的剩余部分）与
**payload 级**（`cached_polyline` 的 `len` 越界，只把这个对象降级为 `foreign(bad_payload)`）。
后者之所以能局部化，是因为 `payload_len` 给了边界。

`report.warnings[]` = 字符串，「合法但可疑」，**数据一律照读**（去重后按发现顺序）：

| warning | 触发 |
|---|---|
| `reserved_nonzero` | 头 `reserved` ≠ 0 |
| `minor_ahead` | 文件 `version_minor` > 本实现 |
| `total_size_overflow` / `_truncated` / `_trailing` | 声明长度与实际字节数不符（或超出安全整数） |
| `flags_reserved_set` | 头 `flags` bit4–31 非 0 |
| `crc_mismatch` | 第 5 节 |
| `chunk_overrun` + `framing_broken` | 分帧断裂（第 3 节） |
| `chunk_count_mismatch` | 走完且无 `ENDC` 但条数不符 |
| `duplicate_meta` / `duplicate_docs` | 第二个及以后的同名 chunk（进 `opaque`，不丢） |
| `meta_not_first` | `META` 不是第 0 个 chunk |
| `page_count_mismatch` | `DOCS.page_count` ≠ PAGE 数 |
| `flags_mismatch` | 头 `flags` ≠ 内容推导值 |
| `page_truncated` | PAGE 声明的对象没读全（伴随 fault） |
| `object_flags_reserved` | 某对象 `flags` bit6–15 非 0 |
| `docs_angle_unit_bad` | `DOCS.angle_unit` 越界，按度处理 |
| `foreign_unknown_type` / `foreign_not_implemented` / `foreign_bad_payload` | 第 18 节 |

## 20. 写出规则

`write(doc, ctxFor?) → Uint8Array`：

1. chunk 顺序 `META → DOCS → PAGE×n → opaque× → ENDC`。`ENDC` 恒为最后一个，`length = 0`。
2. `opaque`（未知 chunk、重复的 META/DOCS）在页面之后**逐字节原样**写出；`ENDC` 不写第二次。
3. 五个推导值按第 4 节重算；`DOCS.page_count` 用实际页数覆写。
4. **`version_minor` 一律写本实现支持的版本号**，不沿用文件头里读到的更大值。
   理由：读入时高于本版本的尾部字段已在重新保存时被丢弃（第 21 节），
   沿用一个写方解释不了的 minor 号，等于让文件头宣称它带着那些字段。
5. 缓存字段按第 17 节从场景现取；调用方不给 `ctxFor` 就写恒等矩阵与空折线——两种写法读回来的几何相同。
6. 写出对「同一份模型」是**确定性**的：字节逐位一致（往返测试第 ④ 条据此断言）。

## 21. 兼容边界：可以改什么，永远不能改什么

**永远不能**（改动即需要 bump `version_major`，而 8.9 禁止在无 major 升级时破坏既有字段语义）：

- 文件头 32 字节布局、chunk 框架的 8 字节、4 字节对齐规则、`length` 不含填充；
- META / DOCS / VIEW / STYLE / OBJECT 记录头内**任何字段的顺序与宽度**（第 10 节：记录无总长前缀）；
- 3.5 与 8.7 已发号的枚举值及其语义；`magic`；
- 已定义类型的既有字段含义（包括「哪几个字节是缓存」——把缓存改成定义会改变读入即丢的语义）。

**可以**（都不需要 major）：

| 通道 | 约束 | 旧读取器行为 |
|---|---|---|
| payload 尾部追加字段 | 必须在 `payload_len` 定界之内 | 按 `payload_len` 跳过剩余字节，其余对象照常 |
| `OBJECT.flags` 保留位 bit6–15 | 一位一个布尔语义 | 读出非零只警告，不改数据 |
| 新 chunk 类型 | 必须可独立解析 | 8.3 跳过；本项目保留字节 |
| 新 `type` 编号 | 只能追加 | 降级 `foreign(unknown_type)`，字节保留 |

本项目实际用到的追加（全部已落进第 13 节的表）：`MEASURE_*.anchor`、`MEASURE_ANGLE.angle_unit/full_circle`、
`TRANSFORM_IMAGE.dx/dy/value/center`、`CALCULATION.anchor/angle_unit`、`PARAMETER.decimals/anchor`、
`LOCUS.cached_curve_count` 及其块，以及 **`DOCS.default_decimals`（第 8 节，唯一一处 chunk 级追加，minor=1）**。

**已知的信息损失（诚实记录）**：尾部追加字段在「旧版本打开新版本另存为」时**会被丢弃**——解码器 `drain()` 掉它们，
写出时不可能凭空补回来。`opaque` 里的 chunk 不受此影响。这正是第 20 节第 4 条必须重写 `version_minor` 的原因：
重存后的文件确实不再带着那些字段。

`drain()`（跳到本段末尾）出现在三处，含义都是 8.4 的前向兼容原则：payload 解析完、`decodeExpr` 读完 `token_count` 个 token、
META / DOCS / PAGE 头解析完（chunk 尾部多余字节）。

## 22. 尺寸账与完整示例

**逐字段宽度速查**

| 项 | 字节 |
|---|---|
| 文件头 | 32 |
| chunk 框架 | 8（`type 4 + length 4`）+ payload + 填充 |
| META | 28 + 字符串字节 |
| DOCS | 26 + `default_font` 字节（minor=1 起） |
| VIEW | 29 |
| PAGE 头 | 45 + `name` 字节 |
| STYLE | 40 + `font_name` 字节 |
| OBJECT 记录头 | 58 + 4·`parent_count` + label + `font_name` 字节 |
| 最小完整记录 | 58（空 payload）/ 74（自由点） |
| `expr` | 2 + Σ(1 + 附加宽度) |

一个最小合法文件（默认 `DOCS.default_font = "sans-serif"`、`app_version = "0.0.1"`、1 个空页）= **184 字节**：
`32 + META 44 + DOCS 44 + PAGE 56 + ENDC 8`。

**完整示例**（404 字节，由 `write()` 真实产出）：1 页 `P`，自由点 `A(0,0)`、`B(4,0)` 与线段 `AB`；
`META.title = "demo"`、`author = ""`、`app_version = "0.0.1"`、两个时间戳都是 `1730419200000`，其余取第 7–9 节的默认值。

```
00000000  47 53 4b 42 01 00 01 00 00 00 00 00 04 00 00 00 |GSKB............|
00000010  94 01 00 00 00 00 00 00 a1 a6 8c 63 00 00 00 00 |...........c....|
00000020  4d 45 54 41 25 00 00 00 04 00 00 00 64 65 6d 6f |META%.......demo|
00000030  00 00 00 00 00 90 05 e5 92 01 00 00 00 90 05 e5 |................|
00000040  92 01 00 00 05 00 00 00 30 2e 30 2e 31 00 00 00 |........0.0.1...|
00000050  44 4f 43 53 24 00 00 00 00 00 0a 00 00 00 73 61 |DOCS$.........sa|
00000060  6e 73 2d 73 65 72 69 66 00 00 40 41 00 00 00 00 |ns-serif..@A....|
00000070  00 00 00 00 00 24 40 01 00 00 00 02 50 41 47 45 |.....$@.....PAGE|

000000a0  00 00 00 00 00 00 00 00 00 00 ff ff ff ff 03 00 |................|
000000b0  00 00 01 00 00 00 01 00 01 00 00 00 01 00 00 00 |................|
000000c0  41 ff 00 00 00 00 00 00 00 00 00 80 3f 00 00 00 |A...........?...|
000000d0  00 40 40 00 00 00 00 00 00 40 41 00 01 00 00 c0 |.@@......@A.....|
000000e0  40 00 00 c0 c0 00 00 00 00 10 00 00 00 00 00 00 |@...............|
000000f0  00 00 00 00 00 00 00 00 00 00 00 00 00 02 00 00 |................|

00000180  c0 c0 00 00 00 00 00 00 00 00 00 00 45 4e 44 43 |............ENDC|
00000190  00 00 00 00                                     |....|
```

逐字段落点（与上面的字节一一对应，全部可由第 2–11 节的宽度独立推出）：

| 偏移 | 字段 | 值 |
|---|---|---|
| `0x00` | `magic` | `"GSKB"` |
| `0x04` `0x06` `0x08` | `major` `minor` `flags` | 1 · **1**（`DOCS.default_decimals`） · 0（无 THMB/HIST/IMGS/TOLS）◇ |
| `0x0c` `0x10` `0x18` `0x1c` | `chunk_count` `total_size` `crc32` `reserved` | 4◇ · 404◇ · `0x638ca6a1`◇ · 0 |
| `0x20` | `META` 框架 | `"META"` `length=37` → 填充 3 字节（`0x4d..0x4f`），chunk 占 `0x20..0x4f` |
| `0x28` / `0x2c` | `title` | `len=4` `"demo"` |
| `0x30` | `author` | `len=0` |
| `0x34` / `0x3c` | `created_at` / `modified_at` | i64 `1730419200000`（`90 05 e5 92 01 …`） |
| `0x44` / `0x48` | `app_version` | `len=5` `"0.0.1"` |
| `0x50` | `DOCS` 框架 | `"DOCS"` `length=36` → 无填充，chunk 占 `0x50..0x7b`（payload `0x58..0x7b`） |
| `0x58` `0x59` | `default_unit` `angle_unit` | 0（cm） · 0（度） |
| `0x5a` / `0x5e` | `default_font` | `len=10` `"sans-serif"` |
| `0x68` | `default_font_size` | f32 `12.0` = `00 00 40 41` |
| `0x6c` | `snap_*` ×3 | `00 00 00` |
| `0x6f` | `grid_spacing` | f64 `10.0` = `00 00 00 00 00 00 24 40`（跨 `0x6f..0x76`） |
| `0x77` | `page_count` ◇ | 1 |
| `0x7b` | `＋ default_decimals` | 2（minor=1 的尾部追加；占掉原来那 1 字节填充，文件总长不变） |
| `0x7c` | `PAGE` 框架 | `"PAGE"` `length=262` → 填充 2，chunk 占 `0x7c..0x18b` |
| `0x84` `0x88`/`0x8c` `0x8d` | `page_id` `name` `flags` | 1 · `len=1` `"P"` · 0 |
| `0x91` | `VIEW`（29 字节，`0x91..0xad`） | scale f64 1.0 · origin 0,0 · `grid_mode` `0xa9`=0 · bg `0xaa`=`ffffffff` |
| `0xae` | `object_count` | 3 → PAGE 头共 46 字节 |
| `0xb2` | 记录 1 | `id=1` `type=0x0001` `flags=0x0001` `pc=0` `label len=1`@`0xbc` `"A"`@`0xc0` |
| `0xc1` | 记录 1 的 `STYLE`（40 字节，`0xc1..0xe8`） | stroke `ff 00 00 00`(=`0x000000ff`) · fill 0 · lw f32 1.0 · ls 0 · ps 0 · ptsize f32 3.0 · `font_name len=0` · fsize 12 · fflags 0 · lvis 1 · loff f32 6 与 −6 · z 0 |
| `0xe9` | 记录 1 的 `payload_len` / `payload` | 16 · `x=f64 0`@`0xed`、`y=f64 0`@`0xf5` → 记录 75 字节（`0xb2..0xfc`） |
| `0xfd` | 记录 2 | 同上，`id=2`，`payload` = `(4.0, 0.0)`@`0x138`/`0x140`，75 字节（`0xfd..0x147`） |
| `0x148` | 记录 3 | `id=3` `type=0x0010` `flags=0x0001` `pc=2` parents `[1,2]`@`0x152` `label len=0`@`0x15a` `STYLE`@`0x15e` `payload_len=0`@`0x186` → 66 字节（`0x148..0x189`） |
| `0x18c` | `ENDC` | `length=0`，8 字节，文件止于 `0x193` = 404 |

三行值得核对的算术：记录 3 比记录 1 少 9 字节（`payload 16 → 0`、`label 1 → 0`，多 8 字节 parents，
`75 − 16 − 1 + 8 = 66`）；`STYLE` 定宽 40 是因为 `font_name` 为空（第 11 节）；
`crc32` 覆盖的是 `0x20..0x193` 这 372 字节（第 5 节，含全部填充）。

## 23. 测试 ↔ 本文节映射

第 9 章的 `.gsb` 要求（每类型往返 + 损坏容错）对应 `test/io/`，共 **248 例**（另有 `test/core/scene_load.test.ts` 10 例覆盖第 18 节的装配级联）：

| 测试文件 | 例数 | 钉住的本文节 |
|---|---|---|
| `gsb_utf8.test.ts` | 11 | 第 6 节（坏序列、孤立代理、往返） |
| `gsb_frame.test.ts` | 22 | 第 2、3、4、5 节（头、对齐、推导值、CRC 覆盖填充、`ENDC` 与走帧） |
| `gsb_payload.test.ts` | 101 | 第 13、14、15、16、17 节：每个类型一对「完整 / 截断到追加字段之前」用例 |
| `gsb_doc.test.ts` | 42 | 第 7、8、9、19、20 节（chunk 缺失与重复、两趟扫描、报告形状、写出顺序；含 `default_decimals` 尾部追加与旧文件缺省 2） |
| `gsb_roundtrip.test.ts` | 72 | 四条总断言 + 第 17、18、21 节 + 验收 7 / 8 |

`gsb_roundtrip.test.ts` 的四条总断言（58 个类型逐一执行）：

1. `report.faults` 与 `warnings` 为空、`invalidIds()` 为空；
2. `doc` 与原 `GsbDocument` **逐字段 `toEqual`**；
3. 场景快照（含 `nextId` 与几何）与装回后一致，拖动任意自由点后「恢复」与「从零重算」逐位相同（3.3）；
4. **从读回的场景再写一次，字节一模一样**——这条同时把「缓存字段与求值同源」（第 17 节）套了进来：
   缓存若不由当前几何推导，第二次写出就会长出另一套字节。

聚合几何（`LOCUS` / `ITERATION`）另有专门覆盖：缓存折线变长后丢弃、±INF 哨兵、`image_count` 伪造
（→ `foreign(bad_payload)` + 重存逐字节保真 + `dropped` 清单）、真实缓存再写逐位一致。

## 24. 还没落地的部分

本文只描述已实现的字节。**以下 chunk / 类型有 8.4 定义、本实现只保证「保留而不丢」**：

| chunk / 类型 | 状态 | 落地时的既定口径 |
|---|---|---|
| `IMGS` | opaque 保留 | 图像**原始字节直接嵌入，不额外压缩**（ARCHITECTURE 2.5：PNG 已压缩，再包一层只增加解码面）；`IMAGE.image_index` 指向本 chunk 内的序号 |
| `TOLS` | opaque 保留 | 工具定义 = 一段命令序列 + 参数元数；`CUSTOM_TOOL_INSTANCE.tool_id` 指向它。参数顺序是语义的一部分（与 13.4 的弧方向同一条理由） |
| `THMB` | opaque 保留 | PNG 字节流原样嵌入；头 `flags` bit0 随内容推导 |
| `HIST` | 默认不写 | 8.3 已注明「通常不保存」。撤销栈属内存（第 12 章禁止拖动中途入栈），落盘只在用户显式选择时 |
| `TEXT` 0x0090 | `foreign(not_implemented)` | `text_len u32 · text · anchor f64[2] · format u8`（0=纯文本 1=LaTeX 子集）；追加口径：无 |
| `LABEL` 0x0091 | 同上 | `text_len · text · offset f32[2]`；`is_label_attached`(flag bit4) 与 `STYLE.label_visible` 的分工在 M4 定 |
| `IMAGE` 0x00A0 | 同上 | `image_index u32 · quad f64[8]` |
| `ACTION_BUTTON` 0x00D0 | 同上 | `action_type u8 · label STR · param STR/字节块`；`param` 依 `action_type` 变长，落地时给每种一个定界 |
| `CUSTOM_TOOL_INSTANCE` 0x00E0 | 同上 | `tool_id u32 · arg_count u32` + parents 即参数 |
| `COORD_SYSTEM` 0x00F0 / `GRID` 0x00F1 | 同上 | 见 8.4。注意与 `VIEW.grid_mode` / `DOCS.grid_spacing` 的口径重叠，落地时必须裁决谁是真值（当前 UI 只有文档级网格） |

~~`BOW_INTERIOR` 0x0054~~ 与 ~~`ANGLE_BISECTOR.branch`~~ 已在 M6 落地，从本表移除：
前者是空 payload 的补号（`parents: [arc]`，见 13.4），后者是 2 字节的尾部追加（见第 13 节表与 13.4）。
两者都不改任何既有字段的顺序与宽度，也不需要新的 chunk 类型。

另外两项**是格式层欠的、但不阻塞 M4**：

- ~~`MEASURE_*.unit_override` 与 `DOCS.default_unit` 的消费者~~ **M4 已闭环**：`display.ts` 的
  `unitSuffixFor()` 按 `item.unitOverride` 优先、否则取 `DOCS.lengthUnit`，长度加单位、面积补平方、
  坐标与角度不加（`test/render/display.test.ts` 的「文本」组逐条钉住）。字段在 M3 落地时随读取器搬运，
  内核文本仍只给「数值 + 角度后缀」，分工没变；本条此前是过时的待办，现更正。
- `PAGE.flags` 与 `COORD_SYSTEM`/`GRID` 的显示层语义尚未逐项实现，读写的只是整数位图。

**剪贴板不进文件，而且没有承载它的 chunk**（M5-C，ARCHITECTURE #110）。8.3 的清单里没有「待粘贴碎片」这一项，
这不是遗漏而是同一条纪律的延续：与撤销栈（`HIST`，默认不写）、视口（`VIEW.scale`/`origin` 不进快照，#98）、
「看着哪一页」（切页不产生命令，#108）一样，剪贴板是**会话状态**而不是文档内容——保存一份文档不该把「用户此刻手上拿着什么」
一起写进去。真要给格式加这一项就得新开 chunk，而禁止事项 5 刚刚说过不许用别的格式替代 `.gsb`。
可观察的那一半在应用侧：`Document` 重建（换纸 / 打开文件）之后 `fragment()` 仍然给得出上一批格子，
而 `.gsb` 的字节里从头到尾没有它们的痕迹——碎片不住在 `Page` 里，`toGsb()` 也就无从把它写出去，
这一条不需要专门的往返用例来证明，它是由「谁持有那块内存」直接决定的（`tools/shot.mjs` 第 111 项钉的是换纸之后碎片仍在，
即它确实活在文档之外）。

**动画的那五项配置同样不进文件，也没有承载它的 chunk**（M5-D，ARCHITECTURE #116）：单次时长、循环模式、缓动、
逐格的起点 / 终点、全局速度倍率。8.4 给的只有 `PARAMETER` 那两个位（`animated u8` · `anim_speed f64`，本实现读它、
也原样写它），剩下的都是播放器 `Animator.configs` 那本会话账。三条理由与上面那节同构：① 2.15 要的是播放器而不是
配置编辑器，而 `from`/`to` 是用户当场试出来的区间、不是构造的一部分；② 给格式添字段就是改第 13 节那张 payload 表，
而那张表是 8.4 给的（ARCHITECTURE 3.5「enum 就是 `.gsb` 类型」是同一条纪律）；③ 参数的 `value`/`min`/`max`/`step`
本来就在文件里，所以重开文件之后区间退回「对象自己的区间」是**自愈**而不是坏数据。

两条与字节有关的细节要写明，否则会被读成 bug：`anim_speed = 0` 的含义是「没配过」而不是「停下」，所以字节里出现 0
是合法值（读进来之后按 1 生效，界面上那一格显示的是此刻生效的倍率而不是那个 0）；而「记录当前状态」虽然是动画唯一
那条会改文档的路，它写的却是驱动量本身（`PARAMETER.value` / `POINT_ON_PATH.t`，都在 8.4 的 payload 之内），
因此它不需要任何新字段——**落进文件的是几何，不是配置**。

**写出侧（M6 / ARCHITECTURE #126）不给格式加任何字段**：「保存 / 另存为」就是 `write(doc.toGsb(meta))`
把当前状态编码成本文第 2–21 节那串字节——浏览器里用 Blob 下载、Electron 里写回路径，两边共用同一个 `write()`；
SVG / PNG 导出压根不进 `.gsb`，它们吃的是渲染层那一帧 `DrawOp[]`（SVG 按 `DrawLayer` 分组、PNG 在离屏 canvas 重放），
与文件字节之间没有第二套真值；「复制为图片」写的是系统剪贴板而不是文档。`version_minor` 因此仍是 M5-E2 升到的 **1**，
本轮没有新增 chunk、没有 payload 追加、没有定宽字段改动。浏览器验收里那句 `write(read(bytes))` 逐字节相等，
验的正是第 9 章的往返口径在真平台侧也成立，而不是只在同一份内存对象上打转。

**读入侧同样不给格式加任何字段**（M6 桌面壳 / ARCHITECTURE #127）：「打开」用 `<input type="file">`
拿到字节后仍走 `read()` → `Document.fromGsb()`，与浏览器验收、`npm run verify:desktop` 共用同一个读取器；
`version_minor` 保持 **1**。PDF 导出走渲染层的打印通道（`printToPDF`）而不是写成新 chunk，
2.17 的打印参数（页面尺寸 / 边距 / 是否显示网格）属界面侧，与字节格式无关。

**打包产物不改格式口径**（#128）：`desktop/pack.mjs` 把 `src/`（含 `io/gsb/` 全套读写器）、`web/`、
`tools/` 原样放进 `resources/app/`；`version_minor` 仍是 1，桌面应用读写的是同一份字节。

**M8b 的三个构造同样不改格式**（#131）：`EXCIRCLE` 0x0036、`BROCARD_FIRST` 0x001b、`BROCARD_SECOND` 0x001c 全部是**空 payload**，
走 8.4 前向兼容路径；`version_minor` 仍是 1，`classifyType` 从 `EVALUATORS` 自动认成 `decoded`。
注意 0x001b / 0x001c 是 M8 点段 0x0014–0x001a 的顺延、0x0036 是圆段 0x0033–0x0035 的顺延——
只追加、不复用、不改变既有语义（8.9）。旁切圆**只占一个编号**：三个旁切圆是同一构造在三种 parents 次序下的实例，
与 `EXCENTER` 的「parents[0] 是所对顶点」约定一致（ARCHITECTURE #131）。

**M8 的十四个预设构造同样不改格式**（#130）：0x0014–0x001a / 0x0024–0x0027 / 0x0033–0x0035 全部是**空 payload**，
与 M7 走同一条 8.4 前向兼容路径；`version_minor` 仍是 1。注意 0x0010–0x0013 已被线类占用，
M8 的点段顺延到 0x0014 起——编号只追加、不复用、不改变既有语义（8.9）。
`TOLS`（自定义工具库）与 `CUSTOM_TOOL_INSTANCE` 0x00e0 仍是本表的待办项，本轮没有动它们。

**M7 的六个专业构造类型同样不改格式**（#129）：0x0006–0x000a 与 0x0023 全部是**空 payload**，
走 8.4 的前向兼容路径——旧读取器按 `payload_len = 0` 正常跳过，新读取器不需要任何新字段；
`classifyType` 从 `EVALUATORS` 自动把它们认成 `decoded`。没有新 chunk、没有定宽字段改动，
`version_minor` 保持 1。
