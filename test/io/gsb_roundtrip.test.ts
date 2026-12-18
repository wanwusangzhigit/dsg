import { describe, expect, it } from 'vitest';
import {
  EVALUATORS,
  ObjType,
  Scene,
  compile,
  compileFunctionSource,
  parse,
  type ExprToken,
  type Params
} from '../../src/core/index';
import { ByteReader, ByteWriter } from '../../src/io/gsb/bytes';
import type { AngleUnit } from '../../src/core/geometry/measure';
import { read, write } from '../../src/io/gsb/doc';
import { assembleFile, CHUNK, parseFrame, type RawChunk } from '../../src/io/gsb/frame';
import { hasFault, hasWarning } from '../../src/io/gsb/fault';
import {
  ANGLE_UNIT,
  GRID_MODE,
  LINE_STYLE,
  OBJ_FLAG,
  POINT_STYLE,
  UNIT,
  defaultMeta,
  type DocsRecord,
  type GsbDocument,
  type ObjectRecord,
  type PageRecord,
  type StyleRecord,
  type ViewRecord
} from '../../src/io/gsb/model';
import { linkPage, sceneEncodeCtx, unlinkPage } from '../../src/io/gsb/link';
import { NO_ENCODE_CTX, type EncodeCtx } from '../../src/io/gsb/payload';
import { expectFOk } from './helpers';

/**
 * 第 9 章那条「每个已实现对象类型都要有一条 .gsb 往返测试」的落地。
 *
 * 每条用例做的是同一件事，而且刻意做**全套**比对：
 *   场景 → PageRecord → 文件字节 → PageRecord → 场景
 * 四步之后要求
 *   ① 报告干净（没有 fault，也没有 warning：任何一个类型写出再读回自带警告，都是格式层的破口）；
 *   ② 文档逐字段一致（id / type / parents / label / STYLE / flags / params / extras / 页面与文档口径）；
 *   ③ 几何逐位一致（3.3 的位级口径，不做近似比较）；
 *   ④ 从读回的场景再写一次，字节一模一样——这一条把「缓存字段与求值同源」（7.5 / 7.7 节）
 *      也套了进来：缓存若不由当前几何推导，第二次写出就会长出另一套字节。
 *
 * 末了还有一条结构性守卫：夹具表必须覆盖 `EVALUATORS` 的全部键。M8 补上 TEXT / IMAGE 的
 * 求值器时，那张表会长出一行，而这里会立刻报缺——不会出现「内核有了、格式没测」的缝。
 */

/** 文档级的非默认口径：每个类型都顺带把它们走一遍，出问题不必等页面级用例 */
const DOCS: DocsRecord = {
  defaultUnit: UNIT.px,
  angleUnit: ANGLE_UNIT.rad,
  defaultFont: 'Noto Serif SC',
  defaultFontSize: 13.5,
  snapEnabled: true,
  snapToGrid: true,
  snapToObject: false,
  gridSpacing: 0.75,
  pageCount: 1,
  defaultDecimals: 4
};

const VIEW: ViewRecord = { scale: 0.875, origin: { x: -12.5, y: 7.25 }, gridMode: GRID_MODE.polar, bgColor: 0x10203000 };

const META = defaultMeta(1700000000000);
const emptyPage = (pageId = 1): PageRecord => ({ pageId, name: `第${pageId}页`, flags: 0b011, view: VIEW, objects: [] });

/** 一套点的夹具：构造任何类型都从这四个点出发，避免每条夹具各写各的坐标 */
class Kit {
  readonly s = new Scene();
  private made = 0;
  readonly A = this.p(0, 0);
  readonly B = this.p(4, 0);
  readonly C = this.p(0, 3);
  readonly D = this.p(4, 4);

  p(x: number, y: number): number {
    return this.add({ type: ObjType.FREE_POINT, value: { x, y } });
  }

  add(params: Params, parents: readonly number[] = []): number {
    const r = this.s.add(params, [...parents]);
    if (!r.ok) {
      throw new Error(`夹具第 ${this.made} 件（${ObjType[params.type]}）构造失败：${r.error.reason} ${JSON.stringify(r.error.detail ?? {})}`);
    }
    this.made += 1;
    return r.value.id;
  }

  noP(type: ObjType, parents: readonly number[]): number {
    return this.add({ type, value: {} } as Params, parents);
  }

  /**
   * 度量类的公共字段固定，差异只在额外的 unit_override / full_circle 那几位。
   * MEASURE_ANGLE 被排除在外：它的 angle_unit 是必填项，见 angle()。
   */
  measure(
    type: Exclude<ObjType, ObjType.MEASURE_ANGLE>,
    parents: readonly number[],
    extra: Record<string, unknown> = {}
  ): number {
    return this.add({ type, value: { decimals: 2, anchor: { x: 1.5, y: -2.5 }, ...extra } } as Params, parents);
  }

  /**
   * 8.4 的 angle_unit 是恒写的单字节：params 里缺省会落 0（deg）、读回成显式 'deg'，
   * 于是「缺省」这个状态本身不可往返。夹具因此一律显式给口径。
   */
  angle(parents: readonly number[], angleUnit: AngleUnit = 'deg', fullCircle = false): number {
    return this.add({ type: ObjType.MEASURE_ANGLE, value: { decimals: 2, anchor: { x: 1.5, y: -2.5 }, angleUnit, fullCircle } }, parents);
  }

  segment(): number {
    return this.noP(ObjType.SEGMENT, [this.A, this.B]);
  }
  line(): number {
    return this.noP(ObjType.LINE, [this.A, this.B]);
  }
  vector(): number {
    return this.noP(ObjType.VECTOR, [this.A, this.B]);
  }
  circle(): number {
    return this.noP(ObjType.CIRCLE_CP, [this.A, this.B]);
  }
  polygon(): number {
    return this.noP(ObjType.POLYGON, [this.A, this.B, this.D]);
  }
  arc(): number {
    return this.add({ type: ObjType.ARC_ON_CIRCLE, value: { t0: 0.1, t1: 0.6 } }, [this.circle()]);
  }
  parameter(value = 3.5): number {
    return this.add({ type: ObjType.PARAMETER, value: { value, min: -10, max: 20, step: 0.5, decimals: 3, anchor: { x: 2, y: 2 } } });
  }
}

const rpn = (src: string): readonly ExprToken[] => {
  const ast = parse(src);
  if (!ast.ok) throw new Error(`表达式文本不合法：${src}`);
  const tokens = compile(ast.value);
  if (!tokens.ok) throw new Error(`表达式编译失败：${src}`);
  return tokens.value;
};

/** 一条夹具 = 一个场景，其中最后一件对象正是要测的类型 */
interface Fixture {
  readonly type: ObjType;
  readonly make: (k: Kit) => void;
}

const FIXTURES: readonly Fixture[] = [
  { type: ObjType.FREE_POINT, make: (k) => void k.p(1.5, -2.5) },
  { type: ObjType.POINT_ON_PATH, make: (k) => void k.add({ type: ObjType.POINT_ON_PATH, value: { t: 0.25 } }, [k.circle()]) },
  { type: ObjType.INTERSECTION, make: (k) => void k.add({ type: ObjType.INTERSECTION, value: { branch: 0 } }, [k.circle(), k.noP(ObjType.CIRCLE_3P, [k.A, k.B, k.C])]) },
  { type: ObjType.MIDPOINT, make: (k) => void k.noP(ObjType.MIDPOINT, [k.A, k.B]) },
  { type: ObjType.PERP_FOOT, make: (k) => void k.noP(ObjType.PERP_FOOT, [k.C, k.segment()]) },
  { type: ObjType.SEGMENT, make: (k) => void k.segment() },
  { type: ObjType.RAY, make: (k) => void k.noP(ObjType.RAY, [k.A, k.B]) },
  { type: ObjType.LINE, make: (k) => void k.line() },
  { type: ObjType.VECTOR, make: (k) => void k.vector() },
  { type: ObjType.PERPENDICULAR, make: (k) => void k.noP(ObjType.PERPENDICULAR, [k.C, k.line()]) },
  { type: ObjType.PARALLEL, make: (k) => void k.noP(ObjType.PARALLEL, [k.C, k.line()]) },
  // branch=1 是尾部追加的非默认值，往返必须把它带回来（而不是被当成空 payload 丢掉）
  { type: ObjType.ANGLE_BISECTOR, make: (k) => void k.add({ type: ObjType.ANGLE_BISECTOR, value: { branch: 1 } }, [k.A, k.B, k.C]) },
  // 截取长度：宿主线段 + 来源线段；等角射线：三点已知角 + 目标直线，branch=1 必须往返
  { type: ObjType.CUT_POINT, make: (k) => void k.noP(ObjType.CUT_POINT, [k.segment(), k.noP(ObjType.SEGMENT, [k.C, k.D])]) },
  { type: ObjType.EQUAL_ANGLE_RAY, make: (k) => void k.add({ type: ObjType.EQUAL_ANGLE_RAY, value: { branch: 1 } }, [k.A, k.B, k.C, k.line()]) },
  // n 等分：线段宿主 + n/k；角宿主是三点，branch 必须往返
  { type: ObjType.DIVIDE_POINT, make: (k) => void k.add({ type: ObjType.DIVIDE_POINT, value: { n: 3, k: 2 } }, [k.segment()]) },
  { type: ObjType.DIVIDE_RAY, make: (k) => void k.add({ type: ObjType.DIVIDE_RAY, value: { n: 4, k: 3, branch: 1 } }, [k.A, k.B, k.C]) },
  { type: ObjType.CIRCLE_CP, make: (k) => void k.circle() },
  { type: ObjType.CIRCLE_CR, make: (k) => void k.noP(ObjType.CIRCLE_CR, [k.A, k.C]) },
  { type: ObjType.CIRCLE_3P, make: (k) => void k.noP(ObjType.CIRCLE_3P, [k.A, k.B, k.C]) },
  { type: ObjType.ARC_ON_CIRCLE, make: (k) => void k.arc() },
  { type: ObjType.ARC_3P, make: (k) => void k.noP(ObjType.ARC_3P, [k.A, k.B, k.C]) },
  { type: ObjType.POLYGON, make: (k) => void k.polygon() },
  { type: ObjType.POLYGON_INTERIOR, make: (k) => void k.noP(ObjType.POLYGON_INTERIOR, [k.polygon()]) },
  { type: ObjType.CIRCLE_INTERIOR, make: (k) => void k.noP(ObjType.CIRCLE_INTERIOR, [k.circle()]) },
  { type: ObjType.SECTOR_INTERIOR, make: (k) => void k.noP(ObjType.SECTOR_INTERIOR, [k.arc()]) },
  { type: ObjType.BOW_INTERIOR, make: (k) => void k.noP(ObjType.BOW_INTERIOR, [k.arc()]) },
  // 专业构造模块：六个新类型都用同一套三点（等角共轭多一个 P）夹具，几何完全由 parents 决定
  { type: ObjType.SYMMEDIAN, make: (k) => void k.noP(ObjType.SYMMEDIAN, [k.A, k.B, k.C]) },
  { type: ObjType.SYMMEDIAN_POINT, make: (k) => void k.noP(ObjType.SYMMEDIAN_POINT, [k.A, k.B, k.C]) },
  { type: ObjType.ISOGONAL_CONJUGATE, make: (k) => void k.noP(ObjType.ISOGONAL_CONJUGATE, [k.A, k.B, k.C, k.D]) },
  { type: ObjType.ORTHOCENTER, make: (k) => void k.noP(ObjType.ORTHOCENTER, [k.A, k.B, k.C]) },
  { type: ObjType.INCENTER, make: (k) => void k.noP(ObjType.INCENTER, [k.A, k.B, k.C]) },
  { type: ObjType.CIRCUMCENTER, make: (k) => void k.noP(ObjType.CIRCUMCENTER, [k.A, k.B, k.C]) },
  // M8 预设工具扩展：十四个类型都是空 payload，几何完全由 parents 决定
  { type: ObjType.CENTROID, make: (k) => void k.noP(ObjType.CENTROID, [k.A, k.B, k.C]) },
  { type: ObjType.EXCENTER, make: (k) => void k.noP(ObjType.EXCENTER, [k.A, k.B, k.C]) },
  { type: ObjType.GERGONNE_POINT, make: (k) => void k.noP(ObjType.GERGONNE_POINT, [k.A, k.B, k.C]) },
  { type: ObjType.NAGEL_POINT, make: (k) => void k.noP(ObjType.NAGEL_POINT, [k.A, k.B, k.C]) },
  { type: ObjType.HARMONIC_CONJUGATE, make: (k) => void k.noP(ObjType.HARMONIC_CONJUGATE, [k.A, k.B, k.p(1, 0)]) },
  { type: ObjType.INVERSE_POINT, make: (k) => void k.noP(ObjType.INVERSE_POINT, [k.A, k.B, k.D]) },
  { type: ObjType.SPIRAL_CENTER, make: (k) => void k.noP(ObjType.SPIRAL_CENTER, [k.A, k.B, k.C, k.D]) },
  { type: ObjType.CIRCUMCIRCLE, make: (k) => void k.noP(ObjType.CIRCUMCIRCLE, [k.A, k.B, k.C]) },
  { type: ObjType.INCIRCLE, make: (k) => void k.noP(ObjType.INCIRCLE, [k.A, k.B, k.C]) },
  { type: ObjType.NINE_POINT_CIRCLE, make: (k) => void k.noP(ObjType.NINE_POINT_CIRCLE, [k.A, k.B, k.C]) },
  { type: ObjType.EULER_LINE, make: (k) => void k.noP(ObjType.EULER_LINE, [k.A, k.B, k.C]) },
  { type: ObjType.SIMSON_LINE, make: (k) => void k.noP(ObjType.SIMSON_LINE, [k.A, k.B, k.C, k.p(4.5, 1.5)]) },
  { type: ObjType.RADICAL_AXIS, make: (k) => void k.noP(ObjType.RADICAL_AXIS, [k.circle(), k.noP(ObjType.CIRCLE_CP, [k.C, k.D])]) },
  { type: ObjType.POLAR_LINE, make: (k) => void k.noP(ObjType.POLAR_LINE, [k.circle(), k.D]) },
  // 切线：外点 + 圆；公切线：两个圆。branch=1 是尾部追加的非默认值，往返必须带回来
  { type: ObjType.TANGENT_LINE, make: (k) => void k.add({ type: ObjType.TANGENT_LINE, value: { branch: 1 } }, [k.D, k.circle()]) },
  { type: ObjType.COMMON_TANGENT, make: (k) => void k.add({ type: ObjType.COMMON_TANGENT, value: { branch: 1 } }, [k.circle(), k.noP(ObjType.CIRCLE_CP, [k.C, k.D])]) },
  // M8b：三个新类型都是空 payload，几何完全由 parents 决定
  { type: ObjType.EXCIRCLE, make: (k) => void k.noP(ObjType.EXCIRCLE, [k.A, k.B, k.C]) },
  { type: ObjType.BROCARD_FIRST, make: (k) => void k.noP(ObjType.BROCARD_FIRST, [k.A, k.B, k.C]) },
  { type: ObjType.BROCARD_SECOND, make: (k) => void k.noP(ObjType.BROCARD_SECOND, [k.A, k.B, k.C]) },
  { type: ObjType.MEASURE_LENGTH, make: (k) => void k.measure(ObjType.MEASURE_LENGTH, [k.segment()]) },
  { type: ObjType.MEASURE_DISTANCE, make: (k) => void k.measure(ObjType.MEASURE_DISTANCE, [k.A, k.B]) },
  { type: ObjType.MEASURE_ANGLE, make: (k) => void k.angle([k.A, k.B, k.C], 'deg', true) },
  { type: ObjType.MEASURE_AREA, make: (k) => void k.measure(ObjType.MEASURE_AREA, [k.polygon()]) },
  { type: ObjType.MEASURE_PERIMETER, make: (k) => void k.measure(ObjType.MEASURE_PERIMETER, [k.polygon()]) },
  { type: ObjType.MEASURE_COORD, make: (k) => void k.measure(ObjType.MEASURE_COORD, [k.A]) },
  { type: ObjType.MEASURE_SLOPE, make: (k) => void k.measure(ObjType.MEASURE_SLOPE, [k.line()]) },
  {
    type: ObjType.MEASURE_RATIO,
    make: (k) => {
      const m1 = k.measure(ObjType.MEASURE_LENGTH, [k.segment()]);
      const m2 = k.measure(ObjType.MEASURE_LENGTH, [k.noP(ObjType.SEGMENT, [k.A, k.C])]);
      k.measure(ObjType.MEASURE_RATIO, [m1, m2]);
    }
  },
  {
    // 引用同时带上 `#`（度量）与 `$`（参数）两条通道：8.7 的 id 编码一次覆盖
    type: ObjType.CALCULATION,
    make: (k) => {
      const par = k.parameter(2);
      const m = k.measure(ObjType.MEASURE_LENGTH, [k.segment()]);
      // 8.7 的引用语法是 `#<id>` / `$<id>`：id 紧跟在 sigil 之后，不加分隔
      k.add({ type: ObjType.CALCULATION, value: { decimals: 4, anchor: { x: -3, y: 1.25 }, angleUnit: 'rad', expr: rpn(`#${m} + sin($${par}) * 2`) } }, [m, par]);
    }
  },
  { type: ObjType.PARAMETER, make: (k) => void k.parameter(7.25) },
  {
    type: ObjType.TRANSFORM_IMAGE,
    make: (k) => void k.add({ type: ObjType.TRANSFORM_IMAGE, value: { kind: 'translate', dx: 0, dy: 0, value: 0, center: { x: 0, y: 0 } } }, [k.circle(), k.vector()])
  },
  {
    type: ObjType.LOCUS,
    make: (k) => {
      const host = k.circle();
      const driver = k.add({ type: ObjType.POINT_ON_PATH, value: { t: 0.25 } }, [host]);
      const traced = k.noP(ObjType.MIDPOINT, [driver, k.D]);
      // 第 7.7 节④：null（用宿主整个定义域）落文件是 ±INF，读回必须还是 null
      k.add({ type: ObjType.LOCUS, value: { sampleCount: 12, tMin: null, tMax: null } }, [driver, traced]);
    }
  },
  {
    type: ObjType.ITERATION,
    make: (k) => {
      const image = k.noP(ObjType.MIDPOINT, [k.A, k.D]);
      k.add({ type: ObjType.ITERATION, value: { depth: 4, depthSource: 0, initialCount: 1 } }, [k.A, image]);
    }
  },
  {
    type: ObjType.TEXT,
    make: (k) => void k.add({ type: ObjType.TEXT, value: { text: '直角三角形 \\(a^2+b^2=c^2\\)', anchor: { x: 2, y: 3 } } }, [])
  },
  {
    type: ObjType.INK,
    make: (k) =>
      void k.add({ type: ObjType.INK, value: { points: [{ x: 0, y: 0 }, { x: 1.5, y: -2 }], color: 0x11223344, width: 0.25 } }, [])
  },
  {
    type: ObjType.COORD_SYSTEM,
    make: (k) =>
      void k.add(
        {
          type: ObjType.COORD_SYSTEM,
          value: {
            origin: { x: 1, y: -2 },
            unit: 0.5,
            rotation: Math.PI / 6,
            bounded: true,
            xMin: -2,
            xMax: 3,
            yMin: -1,
            yMax: 4,
            showGrid: true,
            gridStep: 0.5
          }
        },
        []
      )
  },
  {
    type: ObjType.FUNCTION,
    make: (k) => {
      const host = k.add(
        {
          type: ObjType.COORD_SYSTEM,
          value: {
            origin: { x: 2, y: 1 },
            unit: 2,
            rotation: 0,
            bounded: true,
            xMin: -3,
            xMax: 3,
            yMin: -2,
            yMax: 2,
            showGrid: false,
            gridStep: 1
          }
        },
        []
      );
      const built = compileFunctionSource('sin(x) + x/2');
      if (!built.ok) throw new Error('函数夹具的表达式编译失败');
      k.add(
        { type: ObjType.FUNCTION, value: { source: 'sin(x) + x/2', expr: built.value, xMin: -3, xMax: 3, sampleCount: 64 } },
        [host]
      );
    }
  },
  {
    type: ObjType.SVG_IMAGE,
    make: (k) =>
      void k.add(
        {
          type: ObjType.SVG_IMAGE,
          value: {
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8"/></svg>',
            x: 1,
            y: -2,
            width: 3,
            height: 2
          }
        },
        []
      )
  }
];

/** 给页面记录盖上非默认的显示数据：往返测试因此顺带覆盖了 label / STYLE / flags / extras */
function decorate(page: PageRecord): PageRecord {
  const style = (i: number): StyleRecord => ({
    strokeColor: 0x11223300 + i,
    fillColor: 0x55667788,
    lineWidth: 0.5 + i * 0.25,
    lineStyle: i % 2 === 0 ? LINE_STYLE.dashed : LINE_STYLE.dashDot,
    pointStyle: POINT_STYLE.square,
    pointSize: 4.5,
    fontName: 'Noto Serif SC',
    fontSize: 11.25,
    fontFlags: 3,
    labelVisible: false,
    labelOffset: { x: -2.5, y: 3.5 },
    zOrder: i - 1
  });
  page.objects.forEach((rec, i) => {
    rec.label = `对象 ${rec.id}`;
    rec.flags = i % 2 === 0 ? OBJ_FLAG.visible | OBJ_FLAG.traced : OBJ_FLAG.visible | OBJ_FLAG.locked | OBJ_FLAG.selected;
    rec.style = style(i);
    // extras 只在格式真的带着它的类型上赋值，否则「读回默认值」会把 toEqual 打成假阳性
    if (rec.kind === 'decoded' && rec.type >= ObjType.MEASURE_LENGTH && rec.type <= ObjType.MEASURE_RATIO) rec.extras.unitOverride = 'px';
    if (rec.kind === 'decoded' && rec.type === ObjType.PARAMETER) {
      rec.extras.animated = true;
      rec.extras.animSpeed = 2.5;
    }
  });
  return page;
}

function documentOf(scene: Scene, pageId = 1): { doc: GsbDocument; page: PageRecord } {
  const page = decorate(unlinkPage(emptyPage(pageId), scene));
  return { page, doc: { meta: META, docs: { ...DOCS, pageCount: 1 }, pages: [page], opaque: [] } };
}

/**
 * 多页文档的缓存取材器：记录属于哪一页，缓存字段就从哪一页的场景现取。
 * 靠 id 路由不行（3.2 的 id 只在页内唯一），所以按记录对象的身份分派。
 */
function ctxForPages(entries: readonly { readonly page: PageRecord; readonly scene: Scene }[]): (rec: ObjectRecord) => EncodeCtx {
  const owner = new Map<ObjectRecord, Scene>();
  for (const { page, scene } of entries) for (const rec of page.objects) owner.set(rec, scene);
  return (rec) => {
    const scene = owner.get(rec);
    return scene === undefined ? NO_ENCODE_CTX : sceneEncodeCtx(scene)(rec);
  };
}

/** 全套往返比对（见文件头那四条） */
function expectRoundtripClean(scene: Scene, label: string): void {
  const { doc, page } = documentOf(scene);
  expect(scene.invalidIds(), `${label}：夹具本身就有无效对象`).toEqual([]);
  const bytes = write(doc, sceneEncodeCtx(scene));
  const back = expectFOk(read(bytes));
  const where = `${label}（${bytes.length} 字节）`;
  expect(back.report.faults, `${where} 读出 fault`).toEqual([]);
  expect(back.report.warnings, `${where} 读出 warning`).toEqual([]);
  expect(back.doc, `${where} 文档逐字段一致`).toEqual(doc);
  expect(back.doc.pages[0]!.objects.length, `${where} 对象数`).toBe(page.objects.length);
  const relink = linkPage(back.doc.pages[0]!);
  expect(relink.dropped, `${where} 装回时有对象被丢`).toEqual([]);
  expect(relink.scene.invalidIds(), `${where} 装回后有无效对象`).toEqual([]);
  expect(relink.scene.idsInDepOrder().slice().sort((a, b) => a - b), `${where} id 集合`).toEqual(
    scene.idsInDepOrder().slice().sort((a, b) => a - b)
  );
  expect(relink.scene.lastId, `${where} id 分配水位不被改写`).toBe(scene.lastId);
  expect(relink.scene.snapshot(), `${where} 几何必须逐位一致`).toEqual(scene.snapshot());
  expect([...write(back.doc, sceneEncodeCtx(relink.scene))], `${where} 重新保存应逐位一致`).toEqual([...bytes]);
}

describe('每类型 .gsb 往返（第 9 章硬性要求）', () => {
  for (const f of FIXTURES) {
    it(`${ObjType[f.type]}：场景 → 文件 → 场景，字节与几何逐位一致`, () => {
      const k = new Kit();
      f.make(k);
      // 夹具的构造顺序就是 id 递增顺序，最后一件即被测类型
      expect(k.s.node(k.s.lastId)?.params.type, `${ObjType[f.type]}：夹具最后一件应是本类型`).toBe(f.type);
      expectRoundtripClean(k.s, ObjType[f.type]);
    });
  }

  it('夹具表覆盖 EVALUATORS 的全部键，一个类型都不漏', () => {
    const want = Object.keys(EVALUATORS).map(Number).sort((a, b) => a - b);
    const got = FIXTURES.map((f) => f.type).sort((a, b) => a - b);
    expect(got).toEqual(want);
  });
});

describe('聚合几何的专门覆盖（第 7.5 / 7.7 节）', () => {
  /** LOCUS / ITERATION 之类要多件前置对象的夹具，直接按名字取 */
  function locusScene(): { scene: Scene; locusId: number } {
    const k = new Kit();
    const host = k.circle();
    const driver = k.add({ type: ObjType.POINT_ON_PATH, value: { t: 0.25 } }, [host]);
    const traced = k.noP(ObjType.MIDPOINT, [driver, k.D]);
    const locusId = k.add({ type: ObjType.LOCUS, value: { sampleCount: 24, tMin: 0.1, tMax: 0.9 } }, [driver, traced]);
    return { scene: k.s, locusId };
  }

  function iterationScene(depthSource = 0): { scene: Scene; iterationId: number } {
    const k = new Kit();
    const par = depthSource === 0 ? undefined : k.parameter(3);
    const image = k.noP(ObjType.MIDPOINT, [k.A, k.D]);
    const iterationId = k.add(
      { type: ObjType.ITERATION, value: { depth: 3, depthSource: par ?? 0, initialCount: 1 } },
      par === undefined ? [k.A, image] : [k.A, image, par]
    );
    return { scene: k.s, iterationId };
  }

  it('LOCUS 的 cached_polyline 写出后读回即丢，重算与源几何逐位一致', () => {
    const { scene, locusId } = locusScene();
    const { doc } = documentOf(scene);
    const cached = write(doc, sceneEncodeCtx(scene));
    const bare = write(doc);
    const geom = scene.geometryOf(locusId);
    expect(geom?.kind).toBe('locus');
    const curves = geom?.kind === 'locus' ? geom.curves : [];
    expect(curves.length, '夹具应产出至少一条曲线').toBeGreaterThan(0);
    expect(cached.length, '缓存折线确实写进了文件').toBeGreaterThan(bare.length);
    const back = expectFOk(read(cached));
    expect(back.report.warnings).toEqual([]);
    const relink = linkPage(back.doc.pages[0]!);
    expect(relink.scene.invalidIds()).toEqual([]);
    expect(relink.scene.snapshot()).toEqual(scene.snapshot());
    // 缓存丢弃后由重算补回：轨迹点集必须逐位一致（3.3 的口径，容差不参与）
    const again = relink.scene.geometryOf(locusId);
    expect(again?.kind).toBe('locus');
    expect(JSON.stringify(again)).toBe(JSON.stringify(geom));
    // 重算出的缓存与文件里那份同源，因此再写一次字节不变
    expect([...write(back.doc, sceneEncodeCtx(relink.scene))]).toEqual([...cached]);
  });

  it('LOCUS 的 ±INF 哨兵：null 区间落文件是 ±INF，读回还是 null 而不是无界求值', () => {
    const k = new Kit();
    const host = k.circle();
    const driver = k.add({ type: ObjType.POINT_ON_PATH, value: { t: 0.25 } }, [host]);
    const traced = k.noP(ObjType.MIDPOINT, [driver, k.D]);
    const locusId = k.add({ type: ObjType.LOCUS, value: { sampleCount: 16, tMin: null, tMax: null } }, [driver, traced]);
    expect(k.s.node(locusId)?.state).toBe('valid');
    expectRoundtripClean(k.s, 'LOCUS(null 区间)');
    const bytes = write(documentOf(k.s).doc, sceneEncodeCtx(k.s));
    const back = expectFOk(read(bytes));
    const rec = back.doc.pages[0]!.objects[back.doc.pages[0]!.objects.length - 1]!;
    expect(rec.kind === 'decoded' && rec.params.type === ObjType.LOCUS ? rec.params.value : null).toEqual({
      sampleCount: 16,
      tMin: null,
      tMax: null
    });
  });

  it('ITERATION 的 depth_source 两种口径都往返：0 用常数，非 0 指参数对象且排在最后', () => {
    for (const withSource of [false, true]) {
      const { scene, iterationId } = iterationScene(withSource ? 5 : 0);
      const rec = scene.node(iterationId);
      expect(rec?.state).toBe('valid');
      expect(rec?.params.type).toBe(ObjType.ITERATION);
      if (withSource) expect(rec?.parents[rec.parents.length - 1]).toBe(5);
      expectRoundtripClean(scene, withSource ? 'ITERATION(深度来自参数)' : 'ITERATION(深度为常数)');
    }
  });

  it('image_count 与 initial_count 不一致 = chunk 损坏：对象降级，字节保留（第 7.7 节⑤）', () => {
    const { scene } = iterationScene();
    const { doc } = documentOf(scene);
    const good = write(doc, sceneEncodeCtx(scene));
    const frame = expectFOk(parseFrame(good));
    const payload = frame.chunks.find((c) => c.type === CHUNK.PAGE)!.payload;
    // image_count 是 ITERATION payload 的最后一个 u32，而 ITERATION 是页末对象：从尾部取 4 字节即命中
    const at = payload.length - 4;
    const forged = new Uint8Array(payload);
    const dv = new DataView(forged.buffer);
    dv.setUint32(at, dv.getUint32(at, true) + 2, true);
    const damaged = assembleFile(frame.chunks.map((c) => (c.type === CHUNK.PAGE ? { ...c, payload: forged } : c)));
    const back = expectFOk(read(damaged));
    expect(back.doc.pages[0]!.objects.length, '对象不能凭空消失').toBe(doc.pages[0]!.objects.length);
    const rec = back.doc.pages[0]!.objects[back.doc.pages[0]!.objects.length - 1]!;
    expect(rec.kind).toBe('foreign');
    expect(rec.kind === 'foreign' ? rec.why : null).toBe('bad_payload');
    // 原样字节仍在，重存不洗掉；同时报告说清了是谁、为什么没进场景
    expect([...write(back.doc)]).toEqual([...damaged]);
    const link = linkPage(back.doc.pages[0]!);
    expect(link.dropped.map((d) => d.why)).toEqual(['bad_payload']);
    expect(hasWarning(back.report, 'foreign_bad_payload')).toBe(true);
  });

  it('夹具里 ITERATION 的 image_count 确实按推导值写：与 initial_count 相等', () => {
    const { scene } = iterationScene();
    const { doc } = documentOf(scene);
    const bytes = write(doc, sceneEncodeCtx(scene));
    const payload = expectFOk(parseFrame(bytes)).chunks.find((c) => c.type === CHUNK.PAGE)!.payload;
    const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    expect(dv.getUint32(payload.length - 4, true)).toBe(dv.getUint32(payload.length - 8, true));
  });
});

describe('验收 7：50 件以上混合对象的完整往返', () => {
  /** 一组 31 件对象：点、线、圆、多边形、度量、变换、计算、轨迹 */
  function group(k: Kit, base: number): void {
    const pts = [k.p(base, 0), k.p(base + 4, 0), k.p(base, 3), k.p(base + 4, 4)];
    const seg = k.noP(ObjType.SEGMENT, [pts[0]!, pts[1]!]);
    const line = k.noP(ObjType.LINE, [pts[0]!, pts[1]!]);
    const cir = k.noP(ObjType.CIRCLE_CP, [pts[2]!, pts[3]!]);
    const poly = k.noP(ObjType.POLYGON, [pts[0]!, pts[1]!, pts[3]!]);
    const mid = k.noP(ObjType.MIDPOINT, [pts[0]!, pts[1]!]);
    const foot = k.noP(ObjType.PERP_FOOT, [pts[2]!, seg]);
    const par = k.noP(ObjType.PARALLEL, [pts[2]!, line]);
    const per = k.noP(ObjType.PERPENDICULAR, [pts[3]!, line]);
    // per 是竖直线：它的斜率不存在（out_of_domain），所以只拿来作垂足与距离的对象
    const drop = k.noP(ObjType.PERP_FOOT, [pts[0]!, per]);
    k.add({ type: ObjType.ANGLE_BISECTOR, value: { branch: 0 } }, [pts[0]!, pts[1]!, pts[2]!]);
    const inter = k.add({ type: ObjType.INTERSECTION, value: { branch: 0 } }, [cir, k.noP(ObjType.CIRCLE_3P, pts.slice(0, 3))]);
    const arc = k.add({ type: ObjType.ARC_ON_CIRCLE, value: { t0: 0.15, t1: 0.7 } }, [cir]);
    // 弓形内部与扇形内部共用一条弧，但边界是弦：往返里必须两种都出现，才能验出 bow 标记没被当成普通弧
    k.noP(ObjType.SECTOR_INTERIOR, [arc]);
    k.noP(ObjType.BOW_INTERIOR, [arc]);
    const mLen = k.measure(ObjType.MEASURE_LENGTH, [seg]);
    // 2.6 的 rotate 父序是 [源, 角, 中心]：角度取度量（内核 values 恒为弧度）
    const mAng = k.angle([pts[0]!, pts[1]!, pts[2]!], 'rad');
    const mArea = k.measure(ObjType.MEASURE_AREA, [poly]);
    const onCir = k.add({ type: ObjType.POINT_ON_PATH, value: { t: 0.3 } }, [cir]);
    const traced = k.noP(ObjType.MIDPOINT, [onCir, mid]);
    k.add({ type: ObjType.LOCUS, value: { sampleCount: 10, tMin: null, tMax: null } }, [onCir, traced]);
    k.add(
      { type: ObjType.TRANSFORM_IMAGE, value: { kind: 'rotate', dx: 0, dy: 0, value: 0.5, center: { x: 0, y: 0 } } },
      [cir, mAng, pts[2]!]
    );
    k.add({ type: ObjType.PARAMETER, value: { value: 1.5, min: 0, max: 5, step: 0.25, decimals: 2, anchor: { x: 0, y: 0 } } });
    k.measure(ObjType.MEASURE_PERIMETER, [arc]);
    k.measure(ObjType.MEASURE_COORD, [foot]);
    k.measure(ObjType.MEASURE_SLOPE, [par]);
    k.measure(ObjType.MEASURE_RATIO, [mLen, mArea]);
    k.measure(ObjType.MEASURE_DISTANCE, [drop, inter]);
    k.add({ type: ObjType.CALCULATION, value: { decimals: 3, anchor: { x: 0, y: 0 }, angleUnit: 'deg', expr: rpn(`#${mLen} * 3 + 1`) } }, [mLen]);
  }

  it('两页共 50+ 件：写出→读回→装回，几何逐位一致且报告干净', () => {
    const k1 = new Kit();
    group(k1, 0);
    const k2 = new Kit();
    group(k2, 40);
    const p1 = decorate(unlinkPage(emptyPage(1), k1.s));
    const p2 = decorate(unlinkPage(emptyPage(2), k2.s));
    const total = p1.objects.length + p2.objects.length;
    expect(total, '验收 7 要求 50 件以上').toBeGreaterThanOrEqual(50);
    const idsOf = (p: PageRecord): number[] => p.objects.map((o) => o.id).sort((a, b) => a - b);
    // 3.2 的 id 是**页内**口径：每页都从 1 连续排到 N，与文件里的书写次序无关（写入按拓扑序，不是 id 序）
    expect(idsOf(p1), '第 1 页的 id 应是 1..N').toEqual(Array.from({ length: p1.objects.length }, (_, i) => i + 1));
    expect(idsOf(p2), '第 2 页的 id 也应是 1..N').toEqual(Array.from({ length: p2.objects.length }, (_, i) => i + 1));
    const src: GsbDocument = { meta: META, docs: { ...DOCS, pageCount: 2 }, pages: [p1, p2], opaque: [] };
    const bytes = write(src, ctxForPages([{ page: p1, scene: k1.s }, { page: p2, scene: k2.s }]));
    const back = expectFOk(read(bytes));
    expect(back.report.faults).toEqual([]);
    expect(back.report.warnings).toEqual([]);
    expect(back.doc).toEqual(src);
    const links = back.doc.pages.map((p) => linkPage(p));
    const originals = [k1.s, k2.s];
    links.forEach((link, i) => {
      expect(link.dropped, `第 ${i + 1} 页有对象被丢`).toEqual([]);
      expect(link.scene.invalidIds(), `第 ${i + 1} 页装回后有无效对象`).toEqual([]);
      expect(link.scene.snapshot(), `第 ${i + 1} 页几何必须逐位一致`).toEqual(originals[i]!.snapshot());
    });
    const again = write(back.doc, ctxForPages(back.doc.pages.map((page, i) => ({ page, scene: links[i]!.scene }))));
    expect([...again], '缓存字段由读回的场景重算，字节不该变').toEqual([...bytes]);
  });

  it('单页 60 件：拖动后再写出，读回的场景与重算场景仍然逐位一致', () => {
    const k = new Kit();
    group(k, 0);
    group(k, 60);
    expect(k.s.idsInDepOrder().length).toBeGreaterThanOrEqual(60);
    // 拖一个真正有依赖者的自由点，而且只挪一小步：拖到远处会让两圆不再相交，那时要测的是
    // 无效对象的冻结语义（fuzz 覆盖），不是这里的位级一致。
    // 候选按 id 升序而不是依赖序，并且挨个试一步、试坏了就挪回去：`DepGraph` 对互不依赖的格
    // 没有先后承诺（`test/document/page.test.ts` 第 522 行同一条），拿依赖序里的第一个点来拖，
    // 内核一改兄弟次序这条测试就会拖到另一个点上——而它测的是位级一致，不是「谁排在第一个」。
    // 挪回去能清干净是 3.3 给的保证（自由点回到原坐标 ⇒ 求出的几何逐位相同），所以试错不留痕。
    const candidates = k.s
      .idsInDepOrder()
      .filter((id) => k.s.node(id)?.params.type === ObjType.FREE_POINT && k.s.childrenOf(id).length > 2)
      .sort((a, b) => a - b);
    expect(candidates.length, '夹具里应有被三件以上对象依赖的自由点').toBeGreaterThan(0);
    let target = -1;
    for (const id of candidates) {
      const g = k.s.geometryOf(id);
      if (g === null || g.kind !== 'point') continue;
      expect(k.s.movePoint(id, { x: g.p.x + 0.5, y: g.p.y - 0.25 }).ok).toBe(true);
      if (k.s.invalidIds().length > 0) {
        expect(k.s.movePoint(id, g.p).ok).toBe(true);
        expect(k.s.invalidIds(), `#${id} 挪回去之后不该留退化的（3.3）`).toEqual([]);
        continue;
      }
      target = id;
      break;
    }
    expect(target, '夹具里应有一个挪一小步不弄坏任何构造的自由点').toBeGreaterThan(0);
    expectRoundtripClean(k.s, `拖动后 ${k.s.idsInDepOrder().length} 件`);
  });
});

describe('验收 8：明确报错与最大恢复', () => {
  function twoPageDoc(): { src: GsbDocument; bytes: Uint8Array } {
    const k1 = new Kit();
    k1.p(1, 1);
    k1.noP(ObjType.SEGMENT, [k1.A, k1.B]);
    const k2 = new Kit();
    k2.p(2, 2);
    k2.noP(ObjType.CIRCLE_CP, [k2.A, k2.B]);
    const p1 = decorate(unlinkPage(emptyPage(1), k1.s));
    const p2 = decorate(unlinkPage(emptyPage(2), k2.s));
    const src: GsbDocument = { meta: META, docs: { ...DOCS, pageCount: 2 }, pages: [p1, p2], opaque: [] };
    return { src, bytes: write(src, ctxForPages([{ page: p1, scene: k1.s }, { page: p2, scene: k2.s }])) };
  }

  /** 按 8.3 的 chunk 表定位每个 PAGE 的 payload */
  function pagePayloads(bytes: Uint8Array): Uint8Array[] {
    return expectFOk(parseFrame(bytes)).chunks.filter((c) => c.type === CHUNK.PAGE).map((c) => c.payload);
  }

  function rebuilt(bytes: Uint8Array, index: number, payload: Uint8Array): Uint8Array {
    let seen = -1;
    const chunks: RawChunk[] = expectFOk(parseFrame(bytes)).chunks.map((c) => {
      if (c.type !== CHUNK.PAGE) return c;
      seen += 1;
      return seen === index ? { ...c, payload } : c;
    });
    return assembleFile(chunks);
  }

  /** 独立走一遍 PAGE 头（8.4 的字段顺序），返回第一条 OBJECT 记录的起点 */
  function recordStart(payload: Uint8Array): number {
    const r = new ByteReader(payload);
    r.u32(); // page_id
    r.str(); // name
    r.u32(); // flags
    r.f64(); r.f64(); r.f64(); r.u8(); r.u32(); // VIEW：scale / origin×2 / grid_mode / bg_color
    r.u32(); // object_count
    return r.offset;
  }

  it('后一页坏掉：前一页一个字节不少，报告点明是哪一页断在哪一字段', () => {
    const { src, bytes } = twoPageDoc();
    const second = pagePayloads(bytes)[1]!;
    const damaged = rebuilt(bytes, 1, second.subarray(0, second.length - 20));
    const out = expectFOk(read(damaged));
    const got = out.doc.pages[1]!.objects.length;
    expect(out.doc.pages.length, '坏页也要把已读到的部分交回去').toBe(2);
    expect(out.doc.pages[0]!.objects, '前一页一个字节不少').toEqual(src.pages[0]!.objects);
    expect(got, '页尾掉几条，但已读到的前缀要尽量恢复').toBeGreaterThan(0);
    expect(got, '至少掉一条记录').toBeLessThan(src.pages[1]!.objects.length);
    expect(hasWarning(out.report, 'page_truncated')).toBe(true);
    const fault = out.report.faults.find((f) => f.detail?.['pageId'] !== undefined)!;
    expect(fault.detail?.['pageId'], '报告要点明断在哪一页').toBe(2);
    expect(fault.detail?.['missing'], '缺失条数 = 声明数 − 读到数').toBe(src.pages[1]!.objects.length - got);
  });

  it('页对象的 label 长度字段被打乱：该页停在断点，其它内容与文档口径照常读出', () => {
    const { src, bytes } = twoPageDoc();
    const first = new Uint8Array(pagePayloads(bytes)[0]!);
    const rec = src.pages[0]!.objects[0]!;
    // 头部定宽 id u32 + type u16 + flags u16 + parent_count u16，再跳过 parent_ids
    const labelAt = recordStart(first) + 10 + 4 * rec.parents.length;
    const probe = new ByteWriter();
    probe.str(rec.label);
    const field = probe.take();
    expect([...first.subarray(labelAt, labelAt + field.length)], '算出来的偏移落到的确实是 label 字段').toEqual([...field]);
    new DataView(first.buffer).setUint32(labelAt, 1 << 30, true);
    const out = expectFOk(read(rebuilt(bytes, 0, first)));
    expect(out.doc.pages[0]!.objects, '第一条就读穿，整页停在断点').toEqual([]);
    expect(out.doc.pages[1]!.objects.length, '另一页一个字节不动').toBe(src.pages[1]!.objects.length);
    expect(out.doc.docs).toEqual(src.docs);
    expect(out.doc.meta).toEqual(src.meta);
    expect(hasFault(out.report, 'object_overrun'), '说清是记录读穿').toBe(true);
    const fault = out.report.faults.find((f) => f.detail?.['pageId'] === 1)!;
    expect(fault.detail?.['field']).toBe('label');
    expect(fault.detail?.['missing']).toBe(src.pages[0]!.objects.length);
    expect(hasWarning(out.report, 'page_truncated')).toBe(true);
  });

  it('CRC 覆盖对齐填充：只改一个填充字节也要报 crc_mismatch（8.8）', () => {
    const opaque: RawChunk = { type: 'ZZZZ', payload: new Uint8Array([1, 2, 3]) }; // 3 字节 → 补 1 字节
    const k = new Kit();
    k.p(1, 2);
    const file = write({ meta: META, docs: { ...DOCS, pageCount: 1 }, pages: [decorate(unlinkPage(emptyPage(), k.s))], opaque: [opaque] });
    const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
    let padAt = -1;
    let pos = 32;
    while (pos + 8 <= file.length) {
      const type = String.fromCharCode(file[pos]!, file[pos + 1]!, file[pos + 2]!, file[pos + 3]!);
      const length = dv.getUint32(pos + 4, true);
      if (type === 'ZZZZ') padAt = pos + 8 + length; // 填充字节的第一个
      pos += 8 + ((length + 3) & ~3);
    }
    expect(padAt).toBeGreaterThan(0);
    const damaged = new Uint8Array(file);
    damaged[padAt] = 0x5a;
    const out = expectFOk(read(damaged));
    expect(hasWarning(out.report, 'crc_mismatch')).toBe(true);
    expect(out.doc.pages.length).toBe(1);
    expect(out.doc.opaque).toEqual([opaque]); // 填充不属于 payload，所以内容没变
  });

  it('4 字节对齐：length 只数 payload，填充补的是框架步长', () => {
    const k = new Kit();
    k.p(1, 2);
    const payload = new Uint8Array([7, 8, 9, 0, 1]); // 5 字节：文件里补 3 字节填充
    const file = write({
      meta: META,
      docs: { ...DOCS, pageCount: 1 },
      pages: [decorate(unlinkPage(emptyPage(), k.s))],
      opaque: [{ type: 'ZZZZ', payload }]
    });
    const dv = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const types: string[] = [];
    const strides: number[] = [];
    let pos = 32;
    while (pos + 8 <= file.length) {
      const type = String.fromCharCode(file[pos]!, file[pos + 1]!, file[pos + 2]!, file[pos + 3]!);
      const length = dv.getUint32(pos + 4, true);
      const stride = 8 + ((length + 3) & ~3);
      types.push(type);
      strides.push(stride);
      if (type === 'ZZZZ') {
        expect(length, 'length 记的是 payload 的真实字节数，不含填充').toBe(payload.length);
        expect([...file.subarray(pos + 8, pos + 8 + length)], '未知 chunk 的 payload 一个字节不动').toEqual([...payload]);
      }
      pos += stride;
    }
    expect(pos, '按 chunk 表走到末尾应正好落在文件尾').toBe(file.length);
    expect(strides.every((s) => s % 4 === 0), '每个 chunk 的框架步长都是 4 的倍数').toBe(true);
    expect(types.filter((t) => t === 'ZZZZ').length).toBe(1);
    expect(types[types.length - 1]).toBe('ENDC');
  });

  it('空页面文档也能往返：对象数为 0 不是特殊情况', () => {
    const src: GsbDocument = { meta: META, docs: { ...DOCS, pageCount: 1 }, pages: [emptyPage()], opaque: [] };
    const out = expectFOk(read(write(src)));
    expect(out.doc).toEqual(src);
    expect(out.report.faults).toEqual([]);
    expect(out.report.warnings).toEqual([]);
    expect(linkPage(out.doc.pages[0]!).scene.idsInDepOrder()).toEqual([]);
  });

  it('读出的记录再写一次不涨字节：STR 与 STYLE 的宽度口径两边一致', () => {
    const k = new Kit();
    k.p(1, 2);
    k.noP(ObjType.SEGMENT, [k.A, k.B]);
    const { doc } = documentOf(k.s);
    const once = write(doc, sceneEncodeCtx(k.s));
    const back = expectFOk(read(once));
    const twice = write(back.doc, sceneEncodeCtx(linkPage(back.doc.pages[0]!).scene));
    expect([...twice]).toEqual([...once]);
  });
});
