/**
 * 对象类型枚举 —— 与 `.gsb` 文件的 `type` 字段共用（内部规范 3.5）。
 * 编号即格式中的 u16 值，扩充时只能追加新编号，不得改变既有语义（见 8.9）。
 */
export enum ObjType {
  FREE_POINT = 0x0001,
  POINT_ON_PATH = 0x0002,
  INTERSECTION = 0x0003,
  MIDPOINT = 0x0004,
  PERP_FOOT = 0x0005,
  /** 专业构造模块（M6 之后）：三角形的心与等角共轭族，只追加不改既有编号（8.9） */
  SYMMEDIAN_POINT = 0x0006,
  ISOGONAL_CONJUGATE = 0x0007,
  ORTHOCENTER = 0x0008,
  INCENTER = 0x0009,
  CIRCUMCENTER = 0x000a,
  /** M8 预设工具扩展：近代欧式几何与竞赛构型。0x0010–13 已被线类占用，点段顺延到 0x0014 起（8.9 只追加） */
  CENTROID = 0x0014,
  EXCENTER = 0x0015,
  GERGONNE_POINT = 0x0016,
  NAGEL_POINT = 0x0017,
  HARMONIC_CONJUGATE = 0x0018,
  INVERSE_POINT = 0x0019,
  SPIRAL_CENTER = 0x001a,
  /** M8b：第一 / 第二 Brocard 点（互为等角共轭），只追加不改既有编号 */
  BROCARD_FIRST = 0x001b,
  BROCARD_SECOND = 0x001c,
  /** 截取点：在射线/直线上从起点量出与来源等长的距离（尺规作图的「截取长度」） */
  CUT_POINT = 0x001d,
  /** 线段的第 k 个 n 等分点（k = 1..n-1），几何由宿主线段与 payload 的 n/k 决定 */
  DIVIDE_POINT = 0x001e,

  SEGMENT = 0x0010,
  RAY = 0x0011,
  LINE = 0x0012,
  VECTOR = 0x0013,

  PERPENDICULAR = 0x0020,
  PARALLEL = 0x0021,
  ANGLE_BISECTOR = 0x0022,
  /** 陪位中线：中线关于顶角平分线的等角共轭线，输出一条无限直线 */
  SYMMEDIAN = 0x0023,
  /** M8：欧拉线 / 西姆松线 / 根轴 / 极线 */
  EULER_LINE = 0x0024,
  SIMSON_LINE = 0x0025,
  RADICAL_AXIS = 0x0026,
  POLAR_LINE = 0x0027,
  /** 作一个角等于已知角：以给定射线为一边、在指定一侧作出另一条射线 */
  EQUAL_ANGLE_RAY = 0x0028,
  /** 已知角的第 k 条 n 等分射线（k = 1..n-1），以三点角的顶点为端点 */
  DIVIDE_RAY = 0x0029,

  CIRCLE_CP = 0x0030,
  CIRCLE_CR = 0x0031,
  CIRCLE_3P = 0x0032,
  /** M8：外接圆 / 内切圆 / 九点圆（由三角形三顶点直接构造，不用先作出心再作圆） */
  CIRCUMCIRCLE = 0x0033,
  INCIRCLE = 0x0034,
  NINE_POINT_CIRCLE = 0x0035,
  /** M8b：旁切圆（parents[0] 为所对顶点，轮换即得另两个） */
  EXCIRCLE = 0x0036,
  /** 圆的切线：过圆外一点的切线（外点有两个解，branch 0/1） */
  TANGENT_LINE = 0x0037,
  /** 两圆的公切线：外公切线 branch 0/1、内公切线 branch 2/3（不存在的那类不占位） */
  COMMON_TANGENT = 0x0038,

  ARC_ON_CIRCLE = 0x0040,
  ARC_3P = 0x0041,

  POLYGON = 0x0050,
  POLYGON_INTERIOR = 0x0051,
  CIRCLE_INTERIOR = 0x0052,
  SECTOR_INTERIOR = 0x0053,
  /** 2.3 的「弓形内部」：M6 补号，只追加不改既有语义（ARCHITECTURE 第 7.4 节） */
  BOW_INTERIOR = 0x0054,

  LOCUS = 0x0060,

  MEASURE_LENGTH = 0x0070,
  MEASURE_DISTANCE = 0x0071,
  MEASURE_ANGLE = 0x0072,
  MEASURE_AREA = 0x0073,
  MEASURE_PERIMETER = 0x0074,
  MEASURE_COORD = 0x0075,
  MEASURE_SLOPE = 0x0076,
  MEASURE_RATIO = 0x0077,

  CALCULATION = 0x0080,
  PARAMETER = 0x0081,

  TEXT = 0x0090,
  LABEL = 0x0091,
  /** 自由笔迹（演示与编辑模式的画笔）。点集、颜色与线宽都在 payload 里，无 parents */
  INK = 0x0092,

  IMAGE = 0x00a0,

  TRANSFORM_IMAGE = 0x00b0,
  ITERATION = 0x00c0,
  ACTION_BUTTON = 0x00d0,
  CUSTOM_TOOL_INSTANCE = 0x00e0,

  COORD_SYSTEM = 0x00f0,
  GRID = 0x00f1,
  /** 函数图像 y = f(x)：采样后与 LOCUS 同形（折线族），父对象可选是一个坐标系 */
  FUNCTION = 0x00f2,
  /** 代码 API 插入的 SVG 图片：payload 直接存 SVG 源文本与放置矩形，渲染时整张作为图像绘制 */
  SVG_IMAGE = 0x00f3
}
