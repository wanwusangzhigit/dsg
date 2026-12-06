/** 文字对象当前的整体样式。画布上的文字是单一样式；工具栏改的是整个文本对象 */
export interface TextFormat {
  fontName: string;
  fontSize: number;
  /** `0xRRGGBBAA`，与 StyleRecord.strokeColor 同口径 */
  color: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

export const DEFAULT_TEXT_FORMAT: TextFormat = {
  fontName: 'Times New Roman',
  fontSize: 16,
  color: 0x1f2328ff,
  bold: false,
  italic: false,
  underline: false
};
