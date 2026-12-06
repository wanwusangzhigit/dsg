/**
 * 内核集中管理的数值上限（ARCHITECTURE.md 第 2.7 节的决策）。
 *
 * 这些数字是**实现裁决**而非规范要求：8.7 只给了 `token_count: u16`，8.4 只给了
 * `sample_count` / `depth` 这两个「由调用方填」的字段，都没说上限在哪。
 * 它们防御的对象是损坏的 `.gsb`、病态输入与失控的迭代，不是正常构造——
 * 正常表达式几十到几百 token、轨迹几十到几百采样点，因此上限可以设得很紧。
 */

/** 表达式源文本长度上限：递归下降在读完源文本之前不会碰到 token 上限，所以两者都要 */
export const MAX_EXPR_SOURCE = 4096;

/** RPN token 数上限，编译期与求值期都检查（求值期面对的是文件里读来的 token 流） */
export const MAX_EXPR_TOKENS = 4096;

/**
 * 表达式嵌套深度上限。这条是**硬性自我保护**：
 * 递归下降超了 JS 调用栈会抛 RangeError，而第 12 章要求内核求值永不抛异常，
 * 所以必须在自己的计数器越界之前停下来。
 */
export const MAX_EXPR_DEPTH = 64;

/**
 * 轨迹采样点数上限。每个采样点都要重算一次驱动点的整条下游子树，
 * 所以这条直接决定一次拖动重算的代价，是 7.3「1000 对象 60fps」的主要风险项。
 */
export const MAX_LOCUS_SAMPLES = 2048;

/**
 * 降采样后每条轨迹曲线的点数上限（7.3「采样点超过阈值时降采样（保留特征点）」）。
 * 超限时用 Douglas–Peucker 逐级放宽容差直到落进预算，因此曲线**特征点优先保留**、
 * 直线段被合并——而不是等间隔抽稀，后者会把尖角抹掉。
 */
export const MAX_LOCUS_POINTS = 2048;

/**
 * 降采样容差的起点，取曲线自身尺度的这个比例（相对容差，第 12 章禁止绝对容差）。
 * 1e-5 在千级坐标尺度下约 0.01 单位，远低于像素分辨率，肉眼不可见。
 */
export const LOCUS_RDP_RATIO = 1e-5;

/** 容差最多放宽的次数：LOCUS_RDP_RATIO · 2^12 ≈ 尺度的一半，再宽就没有可保留的形状了 */
export const LOCUS_RDP_ROUNDS = 12;

/** 圆族边界里「一个端点成员圆」用多少段折线近似（纯显示精度，与求值正确性无关） */
export const LOCUS_CIRCLE_POINTS = 96;

/** 函数图像的采样段数上限（与轨迹同量级：每帧最多几千次栈机求值） */
export const MAX_FUNCTION_SAMPLES = 4096;

/** 函数图像默认采样段数：足够平滑，又不会让拖动时每帧的开销失控 */
export const DEFAULT_FUNCTION_SAMPLES = 512;

/** 迭代深度上限（2.7「深度为常数或由参数对象控制」；第 13 章 #7 的答复） */
export const MAX_ITER_DEPTH = 12;

/** 迭代展开出的几何总数上限 = depth × 映象数。超限报 limit_exceeded，属性面板提示「迭代规模过大」 */
export const MAX_ITER_OBJECTS = 20000;
