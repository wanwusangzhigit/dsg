/**
 * 字节 ↔ 名字映射的单测（裁决 #51 的可验证形式）。
 *
 * 这一层的价值全在「只有一个口径」上，所以断言的方式不是「读一个文件看看像不像」，
 * 而是逐条钉住三件事：**双向一致**（读进来再写回去是同一个字节）、**未知值退默认而不是报错**
 * （损坏文件仍要有可读的几何）、**显示位与吸附位取自同一个数**（否则「吸到的格点」与「画出的格线」会分叉）。
 */

import { describe, expect, it } from 'vitest';
import {
  ANGLE_UNIT,
  FONT_FLAG,
  GRID_MODE,
  LINE_STYLE,
  OBJ_FLAG,
  POINT_STYLE,
  UNIT,
  defaultDocs,
  defaultHead,
  defaultStyle,
  defaultView
} from '../../src/io/gsb/model';
import {
  angleUnitCode,
  angleUnitOf,
  displayConfigOf,
  displayStyleOf,
  gridModeCodeOf,
  hasFlag,
  lengthUnitCode,
  lengthUnitOf,
  lineStyleCode,
  lineStyleOf,
  pointStyleCode,
  pointStyleOf,
  styleRecordOf,
  viewportOriginOf,
  viewOfViewport,
  withFlag,
  PAGE_FLAG
} from '../../src/document/map';

describe('映射：字节 ↔ 名字', () => {
  it('四种线型与三种点型双向一致', () => {
    for (const [name, code] of [
      ['solid', LINE_STYLE.solid],
      ['dashed', LINE_STYLE.dashed],
      ['dotted', LINE_STYLE.dotted],
      ['dashDot', LINE_STYLE.dashDot]
    ] as const) {
      expect(lineStyleOf(code)).toBe(name);
      expect(lineStyleCode(name)).toBe(code);
      expect(lineStyleOf(lineStyleCode(name))).toBe(name);
    }
    for (const [name, code] of [
      ['filled', POINT_STYLE.filledCircle],
      ['hollow', POINT_STYLE.hollowCircle],
      ['square', POINT_STYLE.square],
      ['cross', POINT_STYLE.cross]
    ] as const) {
      expect(pointStyleOf(code)).toBe(name);
      expect(pointStyleCode(name)).toBe(code);
    }
  });

  it('单位与角度制双向一致', () => {
    for (const [name, code] of [
      ['cm', UNIT.cm],
      ['px', UNIT.px],
      ['none', UNIT.none]
    ] as const) {
      expect(lengthUnitOf(code)).toBe(name);
      expect(lengthUnitCode(name)).toBe(code);
    }
    expect(angleUnitOf(ANGLE_UNIT.deg)).toBe('deg');
    expect(angleUnitOf(ANGLE_UNIT.rad)).toBe('rad');
    expect(angleUnitCode('rad')).toBe(ANGLE_UNIT.rad);
  });

  it('网格图案双向一致，0 与越界都是「没有网格」', () => {
    expect(gridModeCodeOf('square')).toBe(GRID_MODE.square);
    expect(gridModeCodeOf('triangular')).toBe(GRID_MODE.triangular);
    expect(gridModeCodeOf('polar')).toBe(GRID_MODE.polar);
    expect(displayConfigOf(defaultDocs(), { ...defaultView(), gridMode: GRID_MODE.none }, PAGE_FLAG.showGrid).grid).toBeNull();
    // grid_mode = 200 是没编过的号：退到「无网格」而不是崩掉
    expect(displayConfigOf(defaultDocs(), { ...defaultView(), gridMode: 200 }, PAGE_FLAG.showGrid).grid).toBeNull();
  });

  it('越界字节退默认值而不是报错：一个显示字段不该废掉一整页可读的几何', () => {
    expect(lineStyleOf(200)).toBe('solid');
    expect(pointStyleOf(200)).toBe('filled');
    expect(lengthUnitOf(200)).toBe('cm');
    expect(angleUnitOf(200)).toBe('deg');
    expect(viewportOriginOf(defaultView())).toEqual({ x: 0, y: 0 });
  });

  it('f32 字段不做校验：坏线宽原样交给渲染层兜底（#48 的同一口径）', () => {
    const bad = { ...defaultStyle(), lineWidth: Number.NaN, pointSize: -4 };
    const s = displayStyleOf(bad, OBJ_FLAG.visible);
    expect(s.lineWidthPx).toBeNaN();
    expect(s.pointSizePx).toBe(-4);
  });
});

describe('映射：STYLE ↔ DisplayStyle', () => {
  it('visible 取自 flags 而不是 STYLE（8.4 与 8.5 的分界）', () => {
    expect(displayStyleOf(defaultStyle(), OBJ_FLAG.visible).visible).toBe(true);
    expect(displayStyleOf(defaultStyle(), 0).visible).toBe(false);
    // 「非零即真」：bit0 之外的位不能顺带把可见打开
    expect(displayStyleOf(defaultStyle(), OBJ_FLAG.locked).visible).toBe(false);
  });

  it('font_flags 的三个位翻成三个布尔', () => {
    const s = displayStyleOf({ ...defaultStyle(), fontFlags: FONT_FLAG.bold | FONT_FLAG.underline }, OBJ_FLAG.visible);
    expect([s.bold, s.italic, s.underline]).toEqual([true, false, true]);
  });

  it('名字段原样传下去：空 font_name 的补默认是渲染层按类型决定的（#58）', () => {
    expect(displayStyleOf(defaultStyle(), OBJ_FLAG.visible).fontName).toBe('');
    expect(displayStyleOf({ ...defaultStyle(), fontName: 'serif' }, OBJ_FLAG.visible).fontName).toBe('serif');
  });

  it('STYLE → DisplayStyle → STYLE 逐位一致（重存不因为过一遍渲染层而改字节）', () => {
    const src = {
      ...defaultStyle(),
      strokeColor: 0x12345678,
      fillColor: 0x9abcdef0,
      lineWidth: 2.5,
      lineStyle: LINE_STYLE.dotted,
      pointStyle: POINT_STYLE.cross,
      pointSize: 5,
      fontName: 'DejaVu Serif',
      fontSize: 15,
      fontFlags: FONT_FLAG.italic | FONT_FLAG.underline,
      labelVisible: false,
      labelOffset: { x: -3, y: 9 },
      zOrder: -7
    };
    const back = styleRecordOf(displayStyleOf(src, OBJ_FLAG.visible), src);
    expect(back).toEqual(src);
  });

  it(`label_offset 的 y 符号不改写：${'8.4 的 (6, −6) 就是「右 6 上 6」，翻转的活由视口干（#53）'}`, () => {
    expect(displayStyleOf(defaultStyle(), OBJ_FLAG.visible).labelOffsetPx).toEqual({ x: 6, y: -6 });
  });
});

describe('映射：DOCS + VIEW + PAGE.flags → 画布口径', () => {
  it('网格显示位与图案位缺一不可', () => {
    const view = { ...defaultView(), gridMode: GRID_MODE.square };
    const docs = defaultDocs();
    expect(displayConfigOf(docs, view, PAGE_FLAG.showGrid).grid?.mode).toBe('square');
    expect(displayConfigOf(docs, view, 0).grid).toBeNull();
    expect(displayConfigOf({ ...docs, gridSpacing: 0 }, view, PAGE_FLAG.showGrid).grid).toBeNull();
  });

  it('坐标系只在 bit1 打开时存在，间隔与网格共用同一个 grid_spacing', () => {
    const docs = { ...defaultDocs(), gridSpacing: 7 };
    const cfg = displayConfigOf(docs, defaultView(), PAGE_FLAG.showAxes);
    expect(cfg.axes).not.toBeNull();
    expect(cfg.axes?.unit).toBe(7);
    expect(displayConfigOf(docs, defaultView(), 0).axes).toBeNull();
    // spacing = 0 时坐标系退到兜底单位，而不是画出一堆重合的刻度
    expect(displayConfigOf({ ...defaultDocs(), gridSpacing: 0 }, defaultView(), PAGE_FLAG.showAxes).axes?.unit).toBe(1);
  });

  it('吸附与绘制读同一个 spacing 与 origin：格点不可能漂', () => {
    const docs = { ...defaultDocs(), gridSpacing: 3, snapEnabled: true, snapToGrid: true };
    const cfg = displayConfigOf(
      docs,
      { ...defaultView(), gridMode: GRID_MODE.square },
      PAGE_FLAG.showGrid | PAGE_FLAG.showAxes
    );
    expect(cfg.grid?.spacing).toBe(3);
    expect(cfg.snap.gridSpacing).toBe(3);
    // 三者都**显式带** origin：可选字段留给渲染层补默认的话，网格与坐标系就可能各补各的
    expect(cfg.snap.gridOrigin).toEqual(cfg.grid?.origin);
    expect(cfg.snap.gridOrigin).toEqual(cfg.axes?.origin);
    expect(cfg.snap.gridOrigin).toEqual({ x: 0, y: 0 });
  });

  it('关闭网格显示不改变吸附落点：显示位只管画不管吸', () => {
    const docs = { ...defaultDocs(), gridSpacing: 3, snapEnabled: true, snapToGrid: true };
    const shown = displayConfigOf(docs, { ...defaultView(), gridMode: GRID_MODE.square }, PAGE_FLAG.showGrid);
    const hidden = displayConfigOf(docs, { ...defaultView(), gridMode: GRID_MODE.square }, 0);
    expect(hidden.grid).toBeNull();
    expect(hidden.snap).toEqual(shown.snap);
  });

  it('三个 snap 位各自独立，enabled 是总开关（8.4 的原样读法，不发明策略）', () => {
    const docs = { ...defaultDocs(), snapEnabled: false, snapToGrid: true, snapToObject: true };
    const s = displayConfigOf(docs, defaultView(), 0).snap;
    expect([s.enabled, s.toGrid, s.toObject]).toEqual([false, true, true]);
  });

  it('底色与角度制直通', () => {
    const cfg = displayConfigOf({ ...defaultDocs(), angleUnit: ANGLE_UNIT.rad }, { ...defaultView(), bgColor: 0x11223344 }, 0);
    expect(cfg.bgColor).toBe(0x11223344);
    expect(cfg.angleUnit).toBe('rad');
    expect(cfg.displayDocs.lengthUnit).toBe('cm');
    expect(cfg.displayDocs.defaultFont).toBe('sans-serif');
  });

  it('PAGE 的三个位号就是 8.4 写的低三位；bit2（页锁定）目前没有消费者，只做字节往返', () => {
    expect([PAGE_FLAG.showGrid, PAGE_FLAG.showAxes, PAGE_FLAG.pageLocked]).toEqual([1, 2, 4]);
    // 只认这三位：把 bit3 及更高位传进来不会点亮任何显示开关（那是 OBJECT.flags 的号段）
    const cfg = displayConfigOf({ ...defaultDocs(), gridSpacing: 3 }, { ...defaultView(), gridMode: GRID_MODE.square }, 0b11000);
    expect(cfg.grid).toBeNull();
    expect(cfg.axes).toBeNull();
  });
});

describe('映射：视口 ↔ VIEW', () => {
  it('VIEW.origin 与 Viewport.origin 是同一个定义：读回来不再换算一次（#76）', () => {
    const view = { ...defaultView(), origin: { x: -12.5, y: 4 }, scale: 40 };
    expect(viewportOriginOf(view)).toEqual({ x: -12.5, y: 4 });
    const vp = { origin: viewportOriginOf(view), scale: view.scale };
    expect(viewOfViewport(vp, view)).toEqual(view);
  });

  it('viewOfViewport 只改 scale 与 origin：网格图案与底色不归视口管', () => {
    const view = { ...defaultView(), gridMode: GRID_MODE.polar, bgColor: 0x0f0f0fff };
    const out = viewOfViewport({ origin: { x: 1, y: 2 }, scale: 7 }, view);
    expect(out).toEqual({ ...view, scale: 7, origin: { x: 1, y: 2 } });
  });
});

describe('映射：位操作', () => {
  it('withFlag 置位与清位，hasFlag 判非零', () => {
    expect(hasFlag(0, OBJ_FLAG.visible)).toBe(false);
    expect(withFlag(OBJ_FLAG.locked, OBJ_FLAG.visible, true)).toBe(OBJ_FLAG.locked | OBJ_FLAG.visible);
    expect(withFlag(OBJ_FLAG.visible | OBJ_FLAG.locked, OBJ_FLAG.visible, false)).toBe(OBJ_FLAG.locked);
    // 反复置同一个位不累积
    expect(withFlag(OBJ_FLAG.visible, OBJ_FLAG.visible, true)).toBe(OBJ_FLAG.visible);
  });

  it('默认头就是「可见、未选中、未锁定、未附着标签」', () => {
    expect(defaultHead(3).flags).toBe(OBJ_FLAG.visible);
  });
});
