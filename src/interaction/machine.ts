/**
 * 通用工具状态机（内部规范 5）。
 *
 * 5 的原文是「工具必须实现为**显式状态机**，不允许用一堆散落的 if-else 拼凑」，紧接着又建议
 * 「为每个工具声明参数签名，通用状态机自动累积满足签名的参数，凑齐即构造」。
 * 这两句合起来才是完整的要求：**一台机器 + 一张数据表**。于是这里按 `phase` 分支、
 * 按 `signature`/`arity` 收集参数，全程不知道任何具体工具的名字；新增一个工具只需要往 `tools.ts`
 * 加一行。第 9 节 #70 的可验证形式就是：**本文件的代码里不出现任何按工具 id 的比较**
 * （`tools.test.ts` 用 `?raw` 读入本文件、剥掉注释后扫这一点）。
 *
 * 四条通路（`ToolBehavior`）：
 *   `select`   —— 选择、拖动、框选，不产生几何
 *   `freePoint`—— 一次点击落一个点（点工具、零签名的坐标系插入）
 *   `slots`    —— 按签名攒参数，凑齐即构造
 *   `pan`      —— 抓手工具：左键拖动平移画布（与中键 / Space 共用同一相位）
 *
 * `slots` 通路里「点空白」不是空操作：只要这一格的槽位收得到一个点，落点就装成一个**隐式自由点**
 * （`implicitFilling`），提交时由 `apply.ts` 先建进文档。理由只有一条——4.3 要求悬停预览
 * 「实时预览将要生成的对象」，预览早就把空处落点当成下一个参数画出来了，点击若不接受它，
 * 预览就成了装饰。反过来，收不到点的槽（`scalar` 的比值/旋转角、`onPath` 的轨迹驱动点）
 * 在空白处依然只报文案：画布上凭空变不出一个数。
 *
 * **状态机不改文档**：它只发 `ToolIntent`（`intents.ts`），由 `apply.ts` 落到 `Scene`。
 * 因此这里读 `ctx.scene` 只用于「几何长什么样、这个对象能不能当输入」。
 * 一次事件里连发多个 intent 时，后面的 intent 看不到前面的结果——这是刻意的：
 * 需要串联的多对象操作（复制一组对象做变换）属 M5 的命令层，一次命令做完整件事。
 */

import type { Geometry } from '../core/geometry/geometry';
import type { Vec2 } from '../core/geometry/vec2';
import { sub } from '../core/geometry/vec2';
import { ObjType } from '../core/objects/types';
import { boundsOf, sliderValueAt } from '../render/display';
import { hitTest } from '../render/hit';
import { snapPoint } from '../render/snap';
import type { Viewport, WorldBox } from '../render/viewport';
import { panByScreen, pxToWorld, screenToWorld, zoomAtScreen } from '../render/viewport';
import type { CursorKind, KeyInput, PointerInput, WheelInput } from './events';
import type { ConstructionParent, ToolIntent } from './intents';
import { describeSignature, nextSlot, slotRejectReason } from './slots';
import type { Slot } from './slots';
import type {
  BoxState,
  ConstructSpec,
  DragPoint,
  DragState,
  SliderState,
  HoverInfo,
  SlotFilling,
  Tool,
  ToolContext,
  ToolInput,
  ToolPhase,
  ToolResult
} from './tool';
import { implicitFilling, previewOf } from './tools';
import { findCrossing } from './crossing';
import type { BoxBand } from '../render/display';

/** 框选的方向：从左往右 = 只选完全在框内的；从右往左 = 选与框相交的（2.12「含交叉框选」，裁决 #71） */
type BoxMode = 'contained' | 'crossing';

/** 框选的含入容差（屏幕像素）：与命中容差同源，否则贴着框边的点看得见却进不了框 */
const BOX_TOL_PX = 4;

export class ToolMachine {
  private tool: Tool;
  private phase: ToolPhase = 'idle';
  /** 已装满的槽，顺序即签名顺序。真实对象与空处落的隐式点都算装满（`PENDING_ID` 标出后者） */
  private filled: SlotFilling[] = [];
  private drag: DragState | null = null;
  /** 参数滑块的拖动现场（2.5）；null = 现在没在拖滑块 */
  private slider: SliderState | null = null;
  /** 拖动是否真的动过：按下即松开的一次点击不该留下拖动条目（禁止事项 3 的另一半） */
  private dragMoved = false;
  private box: BoxState | null = null;
  /** 平移的锚：按住那一刻的视口与屏幕点。用锚算而不是逐步累加，外壳晚一帧同步视口也不会漂 */
  private pan: { vp: Viewport; startPx: Vec2 } | null = null;
  private hover: HoverInfo | null = null;
  private status = '';
  private cursor: CursorKind = 'default';

  constructor(tool: Tool) {
    this.tool = tool;
    this.status = defaultStatus(tool, [], null);
    this.cursor = tool.cursorIdle;
  }

  get currentTool(): Tool {
    return this.tool;
  }

  get currentPhase(): ToolPhase {
    return this.phase;
  }

  /**
   * 已收集的参数对象 id（属性面板与「参数不够就灰掉构造菜单项」都要用）。
   * 隐式点没有 id 因而不出现：它此刻还不在文档里，面板不该「选中」一个不存在的对象
   */
  get slotIds(): readonly number[] {
    return this.filled.filter((f) => f.implicit === undefined).map((f) => f.id);
  }

  /* -------------------------------------------------------------- 生命周期 */

  /** 4.1 的第 1 条：随时可切工具。没画完的构造直接丢掉——留着会让新工具收到旧工具的参数 */
  setTool(ctx: ToolContext, tool: Tool): ToolResult {
    this.abandon();
    this.tool = tool;
    // 切到多槽工具就报「先点哪一格」：等鼠标进画布才提示，等于让用户先猜一次
    this.status = defaultStatus(tool, [], this.nextSlotOf());
    this.cursor = tool.cursorIdle;
    return this.result(ctx, [], true);
  }

  /** `Tool.reset()`（5 的接口最后一项）：丢掉当前构造已收集的参数，回到本工具的初始态 */
  reset(ctx: ToolContext): ToolResult {
    this.abandon();
    this.status = defaultStatus(this.tool, [], this.nextSlotOf());
    this.cursor = this.tool.cursorIdle;
    return this.result(ctx, [], true);
  }

  /** 4.3 的「可构造目标高亮」与状态栏提示都从这里取「现在缺什么」 */
  expectedParams(): readonly ExpectedSlot[] {
    const wanted = this.nextSlotOf();
    return this.tool.signature.map((s) => ({ kind: s.kind, role: s.role, expected: s === wanted }));
  }

  /** 外壳改选择集时（全选/反选/面板点选）不需要一个事件，只需要把机器里的瞬时状态对齐 */
  syncSelection(ctx: ToolContext): ToolResult {
    this.status = defaultStatus(this.tool, this.filled, this.nextSlotOf());
    return this.result(ctx, [], false);
  }

  private abandon(): void {
    this.phase = 'idle';
    this.filled = [];
    this.drag = null;
    this.slider = null;
    this.dragMoved = false;
    this.box = null;
    this.pan = null;
    this.hover = null;
  }

  /* ---------------------------------------------------------------- 指针 */

  onPointerDown(ctx: ToolContext, ev: PointerInput): ToolResult {
    return this.handleDown(ctx, ev);
  }

  onPointerMove(ctx: ToolContext, ev: PointerInput): ToolResult {
    return this.handleMove(ctx, ev);
  }

  onPointerUp(ctx: ToolContext, ev: PointerInput): ToolResult {
    return this.handleUp(ctx, ev);
  }

  private handleDown(ctx: ToolContext, ev: PointerInput): ToolResult {
    const px = { x: ev.x, y: ev.y };

    // 中键与 Space 临时抓手：任何工具都先让位给平移（4.6）
    if (ev.button === 'middle' || ctx.spaceDown) {
      this.pan = { vp: ctx.vp, startPx: px };
      this.phase = 'pan';
      this.cursor = 'grabbing';
      this.status = '平移画布（松开或再按 Space 结束）';
      return this.result(ctx, [], true);
    }
    if (ev.button !== 'left') {
      // 右键交给外壳的上下文菜单（4.3 的长按同源），状态机不产生任何变化
      return this.result(ctx, [], false);
    }

    switch (this.tool.behavior) {
      case 'select':
        return this.downSelect(ctx, ev, px);
      case 'freePoint':
        return this.downFreePoint(ctx, px);
      case 'slots':
        return this.downSlots(ctx, px);
      case 'pan':
        // 抓手工具：左键按下即进入与中键/Space 同一条平移通路，松手结束
        this.pan = { vp: ctx.vp, startPx: px };
        this.phase = 'pan';
        this.cursor = 'grabbing';
        this.status = '拖动画布（松手结束）';
        return this.result(ctx, [], true);
    }
  }

  /** 选择工具：命中可拖动的点 → 起拖；命中别的对象 → 只选；空白 → 起框 */
  private downSelect(ctx: ToolContext, ev: PointerInput, px: Vec2): ToolResult {
    const hit = hitTest(ctx.vp, ctx.targets, px);

    // 锁定的对象不需要这里的一条分支：`hitTest` 已经把它从命中表里剔掉了（2.12 的「不可选中」，
    // 裁决 #74），于是按下等于点在空白处 → 起框。「锁定」的判据因此只住在命中表生成处一处
    if (hit === null) {
      // 空白处按下起框选。Shift = 往当前选择里加（2.12「框选」与「Shift 加选」的组合）
      this.box = { startPx: px, nowPx: px, shift: ev.shift };
      this.phase = 'boxSelect';
      this.cursor = 'crosshair';
      this.status = '框选中：松开完成选择，拖动方向决定含入还是相交';
      return this.result(ctx, [], true);
    }

    const wasSelected = ctx.selection.includes(hit.id);
    const intents: ToolIntent[] = [];
    // 只在「这个对象还不在选择集里」时改选择集。两条各自踩过的坑：
    // ① intent 必须只带 `hit.id`——`toggle` 是对整个 ids 逐个取反，把当前选择集一起交进去
    //    等于把已选中的全抹掉，「Shift 加选」退化成「换成这一个」；
    // ② 不按 Shift 也要跳过已选中的成员，否则按下整组拖动的第一个点就把选择塌成一个，
    //    拖的却还是旧的那一组（浏览器验收 2 的第二次拖动只拖走了圆心，半径当场被改坏）
    // 缺口：Shift 点已选中的成员应当减选，2.12 没要求，这里保持不动
    if (!wasSelected) {
      intents.push({
        kind: 'select',
        ids: [hit.id],
        mode: ev.shift ? 'toggle' : 'replace'
      });
    }

    // 参数的命中框里按下改的是**这个数**，不是这个对象的位置（2.5）：滑块矩形由命中表带着，
    // 于是交互层不需要自己量一遍文本；`isDraggable` 对参数根本不成立，所以这条必须在它前面
    const slider = sliderOfHit(ctx, hit.id);
    if (slider !== null) {
      this.slider = slider;
      this.dragMoved = false;
      this.phase = 'dragSlider';
      this.cursor = 'ew-resize';
      this.status = `拖动 ${labelOf(ctx, hit.id)} 的滑块：左右移动改数值，松手记一笔`;
      return this.result(ctx, intents, true);
    }

    if (!ctx.scene.isDraggable(hit.id)) {
      this.cursor = 'pointer';
      this.status = `${labelOf(ctx, hit.id)}：构造对象不能直接拖动，拖动它的父点`;
      return this.result(ctx, intents, true);
    }

    // 组拖（2.12「拖动整组选中对象」）：按下已是选中集一员就整组走，否则这次点击就是把选择换成它自己
    const group = wasSelected ? ctx.selection.filter((id) => ctx.scene.isDraggable(id)) : [hit.id];
    const points = group.map((id) => dragPointOf(ctx, id)).filter((p): p is DragPoint => p !== null);
    if (points.length === 0) return this.result(ctx, intents, true);
    const anchor = points.find((p) => p.id === hit.id) ?? points[0]!;
    this.drag = { startWorld: anchor.from, points };
    this.dragMoved = false;
    this.phase = 'dragPoint';
    this.cursor = 'grabbing';
    this.status = points.length > 1 ? `整组拖动 ${points.length} 个点` : '拖动中';
    return this.result(ctx, intents, true);
  }

  /** 点工具：按下即落点。指针落在合法路径宿主上就作「对象上的点」，否则作自由点（2.1 的两形态） */
  private downFreePoint(ctx: ToolContext, px: Vec2): ToolResult {
    const hover = this.computeHover(ctx, px);
    this.hover = hover;
    // 点在两条曲线的交叉处 = 用户要的是交点，而不是其中一条线上的点（`crossing.ts` 的裁决）。
    // 两个曲线对象一起充当父项，走 `emit` 造一个 INTERSECTION；普通落点仍走下面那条老路
    if (hover.crossing !== null) {
      this.filled = [
        { id: hover.crossing.a.id, geometry: hover.crossing.a.geometry },
        { id: hover.crossing.b.id, geometry: hover.crossing.b.geometry }
      ];
      return this.tryCommit(ctx, hover.world, hover, false);
    }
    const hostSlot = this.tool.signature[0];
    const hit = hover.hit;
    const hostGeom = hit === null ? null : ctx.scene.geometryOf(hit.id);
    // 锁定的路径不会走到这里：`hitTest` 不返回锁定对象，于是宿主判定自然不成立，落点退化成自由点（2.12）
    const canHost =
      hostSlot !== undefined &&
      hit !== null &&
      hostGeom !== null &&
      ctx.scene.isUsableInput(hit.id) &&
      slotRejectReason(hostSlot, hostGeom, typeOf(ctx, hit.id)!) === null;

    const filled: SlotFilling[] = canHost && hit !== null && hostGeom !== null ? [{ id: hit.id, geometry: hostGeom }] : [];
    const params = this.tool.paramsFactory(this.inputOf(ctx, filled, hover.world, hostGeom, canHost, hover.crossing));
    const type = canHost ? this.tool.onPathTarget : this.tool.target;
    if (params === null || type === undefined || type === null) {
      this.cursor = 'not-allowed';
      this.status = '这里放不下点';
      return this.result(ctx, [], true);
    }
    this.phase = 'idle';
    this.cursor = this.tool.cursorIdle;
    // 空签名的工具（新建参数）没有「落在宿主上」这件事，那两条点的文案对它就是不成立；
    // 判据取自工具的数据（签名长度），不是工具 id——#70 要求机器只读表
    this.status =
      this.tool.signature.length === 0
        ? (this.tool.afterStatus ?? `已${this.tool.label}`)
        : canHost
          ? '已在对象上作点'
          : '已作自由点';
    return this.result(ctx, [{ kind: 'construct', type, parents: canHost ? [hit!.id] : [], params }], true);
  }

  /** slots 通路：点一个合法对象装一个槽，然后问能不能提交 */
  private downSlots(ctx: ToolContext, px: Vec2): ToolResult {
    const hover = this.computeHover(ctx, px);
    this.hover = hover;
    const next = this.nextSlotOf();
    // 交点工具：点在两条曲线的交叉处，一击就把两个曲线槽一起装满（GeoGebra 里那个顺手动作）。
    // 只有「一个槽都还没装」时走这条；已经点了一条线的人仍按原签名点第二条
    if (this.filled.length === 0 && hover.crossing !== null) {
      this.filled = [
        { id: hover.crossing.a.id, geometry: hover.crossing.a.geometry },
        { id: hover.crossing.b.id, geometry: hover.crossing.b.geometry }
      ];
      return this.tryCommit(ctx, hover.world, hover, false);
    }
    const hit = hover.hit;
    if (hit === null) {
      // 空白处落点：槽位收得到一个点就装成隐式自由点，收不到就只报文案（见文件头的裁决）
      const implicit = next === null ? null : implicitFilling(next, hover.world);
      if (implicit === null) {
        this.cursor = this.tool.cursorIdle;
        this.status = emptyStatus(this.tool, next, hover.world);
        return this.result(ctx, [], true);
      }
      this.filled.push(implicit);
      return this.tryCommit(ctx, hover.world, hover, false);
    }
    if (next === null) {
      this.cursor = 'not-allowed';
      this.status = `${this.tool.label}：参数已齐，按 Enter 提交`;
      return this.result(ctx, [], true);
    }
    return this.acceptObject(ctx, hit.id, hover.world, hover);
  }

  /**
   * 把一个对象装进下一槽。画布点击（`downSlots`）与对象列表点击（`useObjectFromList`）共用这一条判定，
   * 于是「列表里点得到的」与「画布上点得到的」不会各有一套宽容度。
   */
  private acceptObject(ctx: ToolContext, id: number, world: Vec2, hover: HoverInfo | null): ToolResult {
    const next = this.nextSlotOf();
    if (next === null) {
      this.cursor = 'not-allowed';
      this.status = `${this.tool.label}：参数已齐，按 Enter 提交`;
      return this.result(ctx, [], true);
    }
    const geom = ctx.scene.geometryOf(id);
    const type = typeOf(ctx, id);
    if (geom === null || type === null) {
      this.status = '这个对象还没有有效的几何，不能作参数（3.3）';
      this.cursor = 'not-allowed';
      return this.result(ctx, [], true);
    }
    // 3.3 的原因要盖过槽位类型：invalid 对象在屏幕上看得见、几何也取得到，
    // 只报「线不能作端点」会让人以为是选错了种类，而真正的问题是那个对象已经退化了
    if (!ctx.scene.isUsableInput(id)) {
      this.status = `${labelOf(ctx, id)} 当前无效，不能作参数（3.3）`;
      this.cursor = 'not-allowed';
      return this.result(ctx, [], true);
    }
    if (slotRejectReason(next, geom, type) !== null) {
      this.status = rejectText(next, geom);
      this.cursor = 'not-allowed';
      return this.result(ctx, [], true);
    }
    // 同一个对象可以装两个槽（中点「两个重合的端点」在内核里是合法的退化情形），但同一个槽不能重复装
    if (!this.filled.some((f) => f.id === id)) this.filled.push({ id, geometry: geom });
    return this.tryCommit(ctx, world, hover, false);
  }

  /**
   * 4.5：对象列表的一行就是画布上的那个对象。用着工具时点一行 = 在画布上点它，
   * 落点取对象的包围盒中心（度量锚点、参数方向用它）。返回 null = 这一行不归工具管
   * （选择、点、抓手），调用方照旧把这一行当选择。
   */
  useObjectFromList(ctx: ToolContext, id: number): ToolResult | null {
    if (this.tool.behavior !== 'slots') return null;
    // 拖动/平移进行中时列表不该插手：那些相位里的按下-抬起要成对收尾
    if (this.phase === 'pan' || this.phase === 'dragPoint') return null;
    const geom = ctx.scene.geometryOf(id);
    if (geom === null) {
      this.status = '这个对象还没有有效的几何，不能作参数（3.3）';
      this.cursor = 'not-allowed';
      return this.result(ctx, [], true);
    }
    const box = boundsOf(geom);
    const world = box === null ? { x: 0, y: 0 } : { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    // 列表点击没有指针位置，也就没有交叉处与吸附：hover 只用来把落点与可接受性传给提交那一步
    const hover: HoverInfo = {
      hit: { id, priority: geom.kind === 'point' ? 'point' : 'curve', zOrder: 0, distancePx: 0, nearestWorld: world, param: null },
      acceptable: true,
      world,
      snapMark: null,
      crossing: null
    };
    this.hover = hover;
    return this.acceptObject(ctx, id, world, hover);
  }

  /**
   * 装满一个槽（或按 Enter）之后问一次：能提交就发 construct intent，否则继续收集。
   * `fromEnter` 用来区分「最后一次点击的落点」与「没有落点」——度量文本的锚点走前者。
   */
  private tryCommit(ctx: ToolContext, world: Vec2 | null, hover: HoverInfo | null, fromEnter: boolean): ToolResult {
    const filled = this.fillings(ctx);
    const arity = this.tool.arity === null ? filled.length : this.tool.arity(filled);
    if (arity === null) {
      this.phase = 'collect';
      this.cursor = hover?.acceptable === true ? this.tool.cursorTarget : this.tool.cursorIdle;
      this.status = describeSignature(this.tool.signature, this.filled);
      return this.result(ctx, [], true);
    }
    if (!fromEnter && this.tool.onFull === 'stop') {
      this.phase = 'ready';
      this.cursor = this.tool.cursorTarget;
      this.status = `${this.tool.label}：参数齐了，按 Enter 提交（也可以继续加${this.tool.signature.at(-1)?.role ?? '对象'}）`;
      return this.result(ctx, [], true);
    }
    const hoverGeom = hover?.hit === null || hover === null ? null : this.geometryOfHit(ctx, hover);
    const input = this.inputOf(ctx, filled, world, hoverGeom, hover?.acceptable === true, hover?.crossing ?? null);
    const type = this.tool.target;
    if (type === null) return this.result(ctx, [], false);
    const parents = this.filled.slice(0, arity).map(parentOf);
    let specs: readonly ConstructSpec[];
    if (this.tool.emit !== undefined) {
      // 一槽 → 多对象（n 等分）：所有对象共享同一批父项，隐式点由应用层去重
      const emitted = this.tool.emit(input, parents);
      if (emitted === null || emitted.length === 0) {
        this.phase = 'ready';
        this.cursor = 'not-allowed';
        this.status = `${this.tool.label}：这些参数凑不出合法对象`;
        return this.result(ctx, [], true);
      }
      specs = emitted;
    } else {
      const params = this.tool.paramsFactory(input);
      if (params === null) {
        this.phase = 'ready';
        this.cursor = 'not-allowed';
        this.status = `${this.tool.label}：这些参数凑不出合法对象`;
        return this.result(ctx, [], true);
      }
      specs = [{ type, parents, params }];
    }
    const intents: ToolIntent[] = specs.map((s) => ({ kind: 'construct', type: s.type, parents: s.parents, params: s.params }));
    const label = this.tool.label;
    this.abandon();
    this.status = `${label}：已构造`;
    this.cursor = this.tool.cursorTarget;
    return this.result(ctx, intents, true);
  }

  private handleMove(ctx: ToolContext, ev: PointerInput): ToolResult {
    const px = { x: ev.x, y: ev.y };

    if (this.phase === 'pan' && this.pan !== null) {
      const moved = sub(px, this.pan.startPx);
      const next = panByScreen(this.pan.vp, moved.x, moved.y);
      const changed = next.origin.x !== ctx.vp.origin.x || next.origin.y !== ctx.vp.origin.y;
      return this.result(ctx, [], changed, changed ? next : null);
    }

    // 抓手工具在空闲时始终是「可抓」的光标：指针压到对象上也不该变成禁止符
    if (this.tool.behavior === 'pan') {
      this.cursor = 'grab';
      this.status = '拖动画布';
      return this.result(ctx, [], false);
    }

    if (this.phase === 'dragPoint') {
      const intents = this.dragIntents(ctx, px);
      if (intents.length > 0) this.dragMoved = true;
      return this.result(ctx, intents, true);
    }

    if (this.phase === 'dragSlider' && this.slider !== null) {
      // 中间帧一条命令都不进（禁止事项 3）：改的是 `value` 那一格，夹取与吸附留给求值（#29）。
      // 判「动过没有」不用比位置：`commit` 里那句 `sameSnapshots` 已经把没改变值的拖动免掉了
      this.dragMoved = true;
      const value = sliderValueAt(this.slider.trackPx, { min: this.slider.min, max: this.slider.max }, px.x);
      return this.result(ctx, [{ kind: 'liveParam', id: this.slider.id, value }], true);
    }

    if (this.phase === 'boxSelect' && this.box !== null) {
      const same = this.box.nowPx.x === px.x && this.box.nowPx.y === px.y;
      this.box = { ...this.box, nowPx: px };
      this.status = `框选中：${boxModeOf(this.box) === 'crossing' ? '相交（碰到即选中）' : '含入（整个进框才选中）'}`;
      return this.result(ctx, [], !same);
    }

    // 其余相位就是 4.3 的悬停预览
    const previous = this.hover;
    const hover = this.computeHover(ctx, px);
    this.hover = hover;
    // 三种光标对应三种事实：空处（还能落点）、合法目标（点下去就装槽）、看得见但不能用的目标
    this.cursor = hover.acceptable ? this.tool.cursorTarget : hover.hit === null ? this.tool.cursorIdle : 'not-allowed';
    this.status = this.hoverStatus(ctx, hover);
    return this.result(ctx, [], !sameHover(previous, hover) || this.tool.behavior !== 'select');
  }

  /** 拖动中途的每一帧：`liveMove`/`liveSlide` 立即生效但不进撤销栈（禁止事项 3） */
  private dragIntents(ctx: ToolContext, px: Vec2): ToolIntent[] {
    return intentsFrom(this.drag, this.dragTo(ctx, this.drag, px), false);
  }

  /** 每个被拖点的目标位置 = 它自己的起点 + 同一个位移量（整组保持相对位置） */
  private dragTo(ctx: ToolContext, drag: DragState | null, px: Vec2): Map<number, Vec2> {
    const out = new Map<number, Vec2>();
    if (drag === null) return out;
    const exclude = new Set(drag.points.map((p) => p.id));
    const targets = ctx.targets.filter((t) => !exclude.has(t.id));
    const raw = screenToWorld(ctx.vp, px);
    // 拖动过程也吸附（4.3 的「吸附指示」在拖动中同样要出现），但吸到的位置只用来算位移量
    const snapped = snapPoint(ctx.vp, raw, ctx.snap, targets).world;
    const delta = sub(snapped, drag.startWorld);
    for (const p of drag.points) out.set(p.id, { x: p.from.x + delta.x, y: p.from.y + delta.y });
    return out;
  }

  private handleUp(ctx: ToolContext, ev: PointerInput): ToolResult {
    const px = { x: ev.x, y: ev.y };

    if (this.phase === 'pan') {
      this.pan = null;
      this.phase = 'idle';
      this.cursor = this.tool.cursorIdle;
      this.status = defaultStatus(this.tool, this.filled, this.nextSlotOf());
      return this.result(ctx, [], true);
    }

    if (this.phase === 'dragPoint') {
      const drag = this.drag;
      const moved = this.dragMoved;
      // 位置要在 `this.drag = null` 之前算：`dragTo` 读的是这份现场，晚一步就得到空表，
      // 松手那一帧的位移就丢了（点会停在最后一次 move 的位置）
      const intents = moved ? intentsFrom(drag, this.dragTo(ctx, drag, px), true) : [];
      this.drag = null;
      this.dragMoved = false;
      this.phase = 'idle';
      this.cursor = this.tool.cursorIdle;
      this.status = defaultStatus(this.tool, this.filled, this.nextSlotOf());
      if (intents.length === 0) {
        // 按下即松开 = 一次点击，不留下拖动条目
        return this.result(ctx, [], true);
      }
      // ch.6：松手时才以「起始状态 → 结束状态」构造一条条目，`from` 就是按下那一刻的位置
      this.status = intents.length > 1 ? `已移动整组（${intents.length} 个点）` : '已移动';
      return this.result(ctx, intents, true);
    }

    if (this.phase === 'dragSlider') {
      const slider = this.slider;
      const moved = this.dragMoved;
      // 与 `dragPoint` 同一条道理：矩形要在清现场之前用，否则松手那一帧把最后一段位移丢了
      const value = slider === null ? null : sliderValueAt(slider.trackPx, { min: slider.min, max: slider.max }, px.x);
      this.slider = null;
      this.dragMoved = false;
      this.phase = 'idle';
      this.cursor = this.tool.cursorIdle;
      this.status = defaultStatus(this.tool, this.filled, this.nextSlotOf());
      if (slider === null || !moved || value === null) return this.result(ctx, [], true);
      // 按下即松开 = 一次选中，不留拖动条目；真拖过才配一格「调整滑块」（ch.6）
      this.status = `已调整 ${labelOf(ctx, slider.id)} 的滑块`;
      return this.result(ctx, [{ kind: 'endParam', id: slider.id, from: slider.from, value }], true);
    }

    if (this.phase === 'boxSelect') {
      // 松手那一刻的指针就是框的第二个角：不能停在最后一次 move 的位置上，
      // 否则快速甩一下框会比用户看到的橡皮筋小一圈（浏览器允许 pointerup 不带前一个 move）
      const box = this.box === null ? null : { ...this.box, nowPx: px };
      this.box = null;
      this.phase = 'idle';
      this.cursor = this.tool.cursorIdle;
      if (box === null) return this.result(ctx, [], true);
      const ids = boxSelectIds(ctx, box);
      this.status = ids.length === 0 ? '框选：没有对象进框' : `框选：选中 ${ids.length} 个对象`;
      return this.result(ctx, [{ kind: 'select', ids, mode: box.shift ? 'addToBox' : 'replace' }], true);
    }

    // 构造与落点都发生在按下那一刻，抬起不再产生任何东西（反应更快，也不会出现「按下去没画、抬起来画了」的分裂）
    return this.result(ctx, [], false);
  }

  /* ---------------------------------------------------------------- 键盘 */

  onKey(ctx: ToolContext, ev: KeyInput): ToolResult {
    if (ev.key === 'Escape') {
      if (this.filled.length === 0 && this.phase === 'idle') return this.result(ctx, [], false);
      this.abandon();
      this.status = `${this.tool.label}：已取消本次构造`;
      this.cursor = this.tool.cursorIdle;
      return this.result(ctx, [], true);
    }
    if (ev.key === 'Enter') {
      if (this.tool.behavior !== 'slots') return this.result(ctx, [], false);
      return this.tryCommit(ctx, this.hover?.world ?? null, this.hover, true);
    }
    return this.result(ctx, [], false);
  }

  /* ---------------------------------------------------------------- 滚轮 */

  /** 4.3 的双指缩放/平移：外壳把 gesture 折成倍率或屏幕位移，这里只认这两个数 */
  onWheel(ctx: ToolContext, ev: WheelInput): ToolResult {
    const anchor = { x: ev.x, y: ev.y };
    if (ev.zoomFactor !== 1) {
      const next = zoomAtScreen(ctx.vp, anchor, ev.zoomFactor);
      if (next.scale === ctx.vp.scale) return this.result(ctx, [], false);
      this.cursor = 'grab';
      this.status = `缩放 ${(next.scale / ctx.vp.scale) * 100}%`;
      return this.result(ctx, [], true, next);
    }
    if (ev.panPx.x === 0 && ev.panPx.y === 0) return this.result(ctx, [], false);
    return this.result(ctx, [], true, panByScreen(ctx.vp, ev.panPx.x, ev.panPx.y));
  }

  /* ------------------------------------------------------------ 内部计算 */

  private nextSlotOf(): Slot | null {
    return nextSlot(this.tool.signature, this.filled.length);
  }

  private fillings(ctx: ToolContext): SlotFilling[] {
    const out: SlotFilling[] = [];
    for (const f of this.filled) {
      // 隐式点的几何就是它自己：它不在文档里，没有「最新的求值结果」可读
      if (f.implicit !== undefined) out.push(f);
      else {
        const g = ctx.scene.geometryOf(f.id);
        if (g !== null) out.push({ id: f.id, geometry: g });
      }
    }
    return out;
  }

  private inputOf(
    ctx: ToolContext,
    filled: readonly SlotFilling[],
    hover: Vec2 | null,
    hoverGeometry: Geometry | null,
    hoverAcceptable: boolean,
    crossing: HoverInfo['crossing']
  ): ToolInput {
    return {
      filled,
      hover,
      hoverGeometry,
      hoverAcceptable,
      crossing,
      nextSlot: nextSlot(this.tool.signature, filled.length),
      docs: ctx.docs
    };
  }

  private computeHover(ctx: ToolContext, px: Vec2): HoverInfo {
    const hit = hitTest(ctx.vp, ctx.targets, px);
    const raw = screenToWorld(ctx.vp, px);
    const snapRes = snapPoint(ctx.vp, raw, ctx.snap, ctx.targets);
    const next = this.nextSlotOf();
    let acceptable = false;
    if (hit !== null && next !== null) {
      const geom = ctx.scene.geometryOf(hit.id);
      const type = typeOf(ctx, hit.id);
      acceptable = geom !== null && type !== null && ctx.scene.isUsableInput(hit.id) && slotRejectReason(next, geom, type) === null;
    }
    // 只有显式开了 `crossing` 的工具才付这份代价（每次悬停最多几条曲线的两两求交）；
    // 其余工具一眼都不看，行为与没有这个功能时逐位一致
    const crossing = this.tool.crossing === true && next !== null ? findCrossing(ctx.vp, ctx.targets, ctx.scene, next, px) : null;
    return { hit, acceptable, world: snapRes.world, snapMark: snapRes.marker, crossing };
  }

  private geometryOfHit(ctx: ToolContext, hover: HoverInfo): Geometry | null {
    return hover.hit === null ? null : ctx.scene.geometryOf(hover.hit.id);
  }

  private hoverStatus(ctx: ToolContext, hover: HoverInfo): string {
    if (this.filled.length > 0) return describeSignature(this.tool.signature, this.filled);
    // 交叉处的文案要盖过「线上一点」：用户的意图在这一点上是明确的，先把答案说出来
    if (this.tool.crossing === true && hover.crossing !== null) return `${this.tool.label}：单击作出这两条线的交点`;
    if (this.tool.behavior !== 'slots') return defaultStatus(this.tool, this.filled, this.nextSlotOf());
    const next = this.nextSlotOf();
    if (next === null) return '参数齐了，按 Enter 提交';
    const hit = hover.hit;
    if (hit === null) return emptyStatus(this.tool, next, hover.world);
    if (hover.acceptable) return `${labelOf(ctx, hit.id)} 可作${next.role}`;
    const geom = ctx.scene.geometryOf(hit.id);
    if (geom === null) return '这个对象还没有有效的几何，不能作参数（3.3）';
    if (!ctx.scene.isUsableInput(hit.id)) return `${labelOf(ctx, hit.id)} 当前无效，不能作参数（3.3）`;
    return rejectText(next, geom);
  }

  private result(ctx: ToolContext, intents: readonly ToolIntent[], changed: boolean, viewport: Viewport | null = null): ToolResult {
    const preview = this.previewFor(ctx);
    return {
      intents,
      viewport,
      cursor: this.cursor,
      status: this.status,
      preview,
      snapMark: this.hover?.snapMark ?? null,
      hoverId: this.hoverHighlightId(),
      slots: this.slotIds,
      box: this.boxBand(),
      changed
    };
  }

  /**
   * 描边的判据就是点击的判据（4.3）：`slots` 工具只描「点下去真能装进下一槽」的目标，
   * 否则高亮会变成一句谎话——用户照着描边点下去，却收到「线不能作圆」。
   * 选择工具没有槽可装，命中什么就反馈什么。
   */
  private hoverHighlightId(): number | null {
    const hover = this.hover;
    if (hover === null || hover.hit === null) return null;
    return this.tool.behavior === 'select' || hover.acceptable ? hover.hit.id : null;
  }

  /** 只有「还没画完」的状态需要预览：拖动、框选、平移时再叠一层「将要生成的对象」就是干扰 */
  private previewFor(ctx: ToolContext): readonly Geometry[] {
    if (this.phase !== 'idle' && this.phase !== 'collect' && this.phase !== 'ready') return [];
    if (this.tool.behavior === 'select' || this.hover === null) return [];
    const filled = this.fillings(ctx);
    const input = this.inputOf(ctx, filled, this.hover.world, this.geometryOfHit(ctx, this.hover), this.hover.acceptable, this.hover.crossing);
    return previewOf(this.tool, input);
  }

  private boxBand(): BoxBand | null {
    if (this.box === null) return null;
    return { aPx: this.box.startPx, bPx: this.box.nowPx, crossing: boxModeOf(this.box) === 'crossing' };
  }
}

/* ------------------------------------------------------------------ 自由函数 */

/** `expectedParams()` 对外给出的形状：面板只关心「要什么种类、叫什么、现在缺不缺它」 */
export interface ExpectedSlot {
  readonly kind: Slot['kind'];
  readonly role: string;
  readonly expected: boolean;
}

function defaultStatus(tool: Tool, filled: readonly unknown[], next: Slot | null): string {
  if (tool.behavior === 'select') return '选择：单击选中，Shift 加选，空白处拖动框选，按住点可拖动';
  // 无槽工具（2.5 的新建参数）没有「缺哪一格」可报，能说的只有「点一下就放下」
  if (tool.signature.length === 0 && tool.target !== null) return `${tool.label}：单击画布放一个${typeLabel(tool.target)}`;
  if (filled.length === 0) return next === null ? tool.label : `${tool.label}：请点选${next.role}`;
  return describeSignature(tool.signature, filled);
}

/**
 * 空白处悬停的文案：能落点就说「此处可落」，不能落点就明说要选已有对象。
 * 判据与点击走的是同一个 `implicitFilling`，于是不可能出现「提示说能落、点下去没反应」。
 */
function emptyStatus(tool: Tool, next: Slot | null, world: Vec2): string {
  if (next === null) return '参数齐了，按 Enter 提交';
  return implicitFilling(next, world) === null
    ? `${tool.label}：空白处放不下${next.role}，请点选一个已有对象`
    : `${tool.label}：此处可落${next.role}`;
}

/**
 * 命中目标 → 滑块拖动现场。判据全在数据里：命中表带 `sliderPx` 的只有求值结果带区间的那些对象，
 * 而区间是 `PARAMETER` 的求值附带的（2.5），所以以后谁给内核加了第二种可拖的数，这里不用改。
 */
function sliderOfHit(ctx: ToolContext, id: number): SliderState | null {
  const target = ctx.targets.find((t) => t.id === id);
  const trackPx = target?.sliderPx;
  const g = target?.geometry;
  if (trackPx === undefined || g === undefined || g.kind !== 'measure') return null;
  const range = g.range;
  if (range === undefined || range === null) return null;
  return { id, trackPx, min: range.min, max: range.max, from: g.values[0] ?? range.min };
}

/**
 * 装好的槽 → `construct` 的父项：真实对象给 id，空处落的隐式点给坐标。
 * 状态机到此为止都不建对象（3.1），建点的动作在 `apply.ts` 的唯一入口处发生。
 */
function parentOf(f: SlotFilling): ConstructionParent {
  return f.implicit ?? f.id;
}

function typeOf(ctx: ToolContext, id: number): ObjType | null {
  return ctx.scene.node(id)?.params.type ?? null;
}

function labelOf(ctx: ToolContext, id: number): string {
  const type = typeOf(ctx, id);
  return type === null ? `#${id}` : `${typeLabel(type)} #${id}`;
}

/** 状态栏与属性面板共用的类型中文名（4.5 的提示不该只报十六进制编号） */
const TYPE_LABELS: Partial<Record<ObjType, string>> = {
  [ObjType.FREE_POINT]: '自由点',
  [ObjType.POINT_ON_PATH]: '对象上的点',
  [ObjType.INTERSECTION]: '交点',
  [ObjType.MIDPOINT]: '中点',
  [ObjType.PERP_FOOT]: '垂足',
  [ObjType.SYMMEDIAN_POINT]: '陪位点',
  [ObjType.ISOGONAL_CONJUGATE]: '等角共轭点',
  [ObjType.ORTHOCENTER]: '垂心',
  [ObjType.INCENTER]: '内心',
  [ObjType.CIRCUMCENTER]: '外心',
  [ObjType.CENTROID]: '重心',
  [ObjType.EXCENTER]: '旁心',
  [ObjType.GERGONNE_POINT]: '葛尔刚点',
  [ObjType.NAGEL_POINT]: '纳格尔点',
  [ObjType.HARMONIC_CONJUGATE]: '调和共轭点',
  [ObjType.INVERSE_POINT]: '反演点',
  [ObjType.SPIRAL_CENTER]: '螺旋相似中心',
  [ObjType.EULER_LINE]: '欧拉线',
  [ObjType.SIMSON_LINE]: '西姆松线',
  [ObjType.RADICAL_AXIS]: '根轴',
  [ObjType.POLAR_LINE]: '极线',
  [ObjType.CIRCUMCIRCLE]: '外接圆',
  [ObjType.INCIRCLE]: '内切圆',
  [ObjType.NINE_POINT_CIRCLE]: '九点圆',
  [ObjType.EXCIRCLE]: '旁切圆',
  [ObjType.BROCARD_FIRST]: '第一 Brocard 点',
  [ObjType.BROCARD_SECOND]: '第二 Brocard 点',
  [ObjType.SEGMENT]: '线段',
  [ObjType.RAY]: '射线',
  [ObjType.LINE]: '直线',
  [ObjType.VECTOR]: '向量',
  [ObjType.PERPENDICULAR]: '垂线',
  [ObjType.PARALLEL]: '平行线',
  [ObjType.ANGLE_BISECTOR]: '角平分线',
  [ObjType.CUT_POINT]: '截取点',
  [ObjType.EQUAL_ANGLE_RAY]: '等角射线',
  [ObjType.DIVIDE_POINT]: '等分点',
  [ObjType.DIVIDE_RAY]: '等分射线',
  [ObjType.SYMMEDIAN]: '陪位中线',
  [ObjType.CIRCLE_CP]: '圆',
  [ObjType.CIRCLE_CR]: '圆（半径）',
  [ObjType.CIRCLE_3P]: '圆（三点）',
  [ObjType.TANGENT_LINE]: '切线',
  [ObjType.COMMON_TANGENT]: '公切线',
  [ObjType.ARC_ON_CIRCLE]: '弧',
  [ObjType.ARC_3P]: '弧（三点）',
  [ObjType.POLYGON]: '多边形',
  [ObjType.POLYGON_INTERIOR]: '多边形内部',
  [ObjType.CIRCLE_INTERIOR]: '圆内部',
  [ObjType.SECTOR_INTERIOR]: '扇形内部',
  [ObjType.BOW_INTERIOR]: '弓形内部',
  [ObjType.LOCUS]: '轨迹',
  [ObjType.MEASURE_LENGTH]: '长度',
  [ObjType.MEASURE_DISTANCE]: '距离',
  [ObjType.MEASURE_ANGLE]: '角度',
  [ObjType.MEASURE_AREA]: '面积',
  [ObjType.MEASURE_PERIMETER]: '周长',
  [ObjType.MEASURE_COORD]: '坐标',
  [ObjType.MEASURE_SLOPE]: '斜率',
  [ObjType.MEASURE_RATIO]: '比值',
  [ObjType.TRANSFORM_IMAGE]: '变换像',
  [ObjType.ITERATION]: '迭代',
  // 上面那一张当年是照着「有工具能造出来的种类」抄的，于是没有工具、只能从面板或菜单进来的一类
  // （参数、文本、图片、按钮）一个个漏成「对象 0x81」——撤销菜单与状态栏上出现十六进制编号，
  // 就是 4.1 说的「用户看不出这是干什么」。补全，并由 `machine.test.ts` 那条「全枚举都要有名」钉住
  [ObjType.CALCULATION]: '计算值',
  [ObjType.PARAMETER]: '参数',
  [ObjType.TEXT]: '文本',
  [ObjType.LABEL]: '标签',
  [ObjType.INK]: '笔迹',
  [ObjType.IMAGE]: '图片',
  [ObjType.ACTION_BUTTON]: '操作按钮',
  [ObjType.CUSTOM_TOOL_INSTANCE]: '自定义工具',
  [ObjType.COORD_SYSTEM]: '坐标系',
  [ObjType.GRID]: '网格',
  [ObjType.FUNCTION]: '函数图像',
  [ObjType.SVG_IMAGE]: 'SVG 图片'
};

export function typeLabel(type: ObjType): string {
  return TYPE_LABELS[type] ?? `对象 0x${type.toString(16)}`;
}

/** `slotRejectReason` 的枚举码翻成人话：4.3 的高亮判据与这段文案同源，不会一处说能填一处说不能 */
function rejectText(slot: Slot, geom: Geometry): string {
  // `requires` 的失败原因不能只说「点不能作驱动点」：点可以，缺的是「这个点挂在某条路径上」
  if (slot.requires === 'onPath' && geom.kind === 'point') {
    return '驱动点必须是能沿路径拖动的点：先用「点」工具在线段、圆或弧上作一个点';
  }
  if (slot.requires === 'closed' && geom.kind === 'polygon') return '多边形必须闭合才能作内部';
  return `${labelOfKind(geom)}不能作${slot.role}`;
}

function labelOfKind(g: Geometry): string {
  switch (g.kind) {
    case 'point':
      return '点';
    case 'segment':
      return '线段';
    case 'ray':
      return '射线';
    case 'line':
      return '直线';
    case 'vector':
      return '向量';
    case 'circle':
      return '圆';
    case 'arc':
      return '弧';
    case 'polygon':
      return '多边形';
    case 'measure':
      return '度量';
    case 'locus':
      return '轨迹';
    case 'coord':
      return '坐标系';
    case 'iteration':
      return '迭代';
    case 'text':
      return '文本';
    case 'ink':
      return '笔迹';
    case 'image':
      return '图像';
    default:
      return '这个对象';
  }
}

/**
 * 拖动现场 → intent 列表。`live` 与 `end` 两种只差 `from` 字段与「进不进撤销栈」，
 * 位移计算共用同一条公式，所以松手那一帧落下的位置与最后一帧预览的位置必然一致。
 */
function intentsFrom(drag: DragState | null, to: Map<number, Vec2>, end: boolean): ToolIntent[] {
  if (drag === null) return [];
  return drag.points
    .map((p): ToolIntent | null => {
      const pos = to.get(p.id);
      if (pos === undefined) return null;
      if (p.onPath) return end ? { kind: 'endSlide', id: p.id, from: p.from, to: pos } : { kind: 'liveSlide', id: p.id, to: pos };
      return end ? { kind: 'endMove', id: p.id, from: p.from, to: pos } : { kind: 'liveMove', id: p.id, to: pos };
    })
    .filter((i): i is ToolIntent => i !== null);
}

function dragPointOf(ctx: ToolContext, id: number): DragPoint | null {
  const g = ctx.scene.geometryOf(id);
  if (g === null || g.kind !== 'point') return null;
  return { id, from: g.p, onPath: typeOf(ctx, id) === ObjType.POINT_ON_PATH };
}

function sameHover(a: HoverInfo | null, b: HoverInfo | null): boolean {
  if (a === null || b === null) return a === b;
  if ((a.hit?.id ?? -1) !== (b.hit?.id ?? -1)) return false;
  if (a.acceptable !== b.acceptable) return false;
  // 交叉处的出现/消失/换一对曲线都要重画：预览点是它画出来的
  const ca = a.crossing;
  const cb = b.crossing;
  if ((ca === null) !== (cb === null)) return false;
  if (ca !== null && cb !== null && (ca.a.id !== cb.a.id || ca.b.id !== cb.b.id || ca.branch !== cb.branch)) return false;
  return a.world.x === b.world.x && a.world.y === b.world.y;
}

function boxModeOf(box: BoxState): BoxMode {
  return box.nowPx.x < box.startPx.x ? 'crossing' : 'contained';
}

/**
 * 框选含入判定（裁决 #71）。
 *
 * 屏幕框折成世界包围盒，「完全在框内」= 对象的包围盒被它包含。两个例外由几何本身决定：
 * 射线与直线是无界的，任何框都装不下它们，只有交叉框能选中。
 * 容差用 `pxToWorld(BOX_TOL_PX)` 补上，否则贴着框边的点在像素上看得见、逻辑上在框外——
 * 这是第 12 节 #2「判定要用相对量」在框选上的同一件事。
 */
function boxSelectIds(ctx: ToolContext, box: BoxState): number[] {
  const a = screenToWorld(ctx.vp, box.startPx);
  const b = screenToWorld(ctx.vp, box.nowPx);
  const sel: WorldBox = {
    minX: Math.min(a.x, b.x),
    maxX: Math.max(a.x, b.x),
    minY: Math.min(a.y, b.y),
    maxY: Math.max(a.y, b.y)
  };
  const pad = pxToWorld(ctx.vp, BOX_TOL_PX);
  const crossing = boxModeOf(box) === 'crossing';
  const out: number[] = [];
  for (const t of ctx.targets) {
    // 这一处必须自己挡锁定：框选走的是包围盒判定，不经过 `hitTest`（裁决 #74 的另一半）
    if (t.locked === true) continue;
    if (!ctx.scene.isUsableInput(t.id)) continue;
    const bounds = boundsOf(t.geometry);
    if (bounds === null) continue;
    const unbounded = t.geometry.kind === 'ray' || t.geometry.kind === 'line';
    if (crossing) {
      if (intersectsBox(sel, bounds, pad)) out.push(t.id);
    } else if (!unbounded && containsBox(sel, bounds, pad)) {
      out.push(t.id);
    }
  }
  // `targets` 是依赖序（父在子前），同一批独立对象的先后只是实现细节；
  // 选择集按 id 升序给出去，「选中 3 个」这件事在两次相同操作上必须写成同一个数组
  return out.sort((p, q) => p - q);
}

function intersectsBox(sel: WorldBox, b: WorldBox, pad: number): boolean {
  return sel.minX - pad <= b.maxX && b.minX <= sel.maxX + pad && sel.minY - pad <= b.maxY && b.minY <= sel.maxY + pad;
}

function containsBox(sel: WorldBox, b: WorldBox, pad: number): boolean {
  return sel.minX - pad <= b.minX && b.maxX <= sel.maxX + pad && sel.minY - pad <= b.minY && b.maxY <= sel.maxY + pad;
}
