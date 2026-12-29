import { CUSTOM_PANEL_LABEL, isDisplay } from "../display/device";
import type { Component, Document } from "../shared/types";

/** Display translations only; native attribute names and standard values stay intact. */
export const propertyLabels: Record<string, string> = {
  VccGndPorts: "显示电源和地引脚",
  ShowInternalStructure: "显示内部结构",
  facing: "方向",
  width: "数据位宽",
  addrWidth: "地址位宽",
  dataWidth: "数据位宽",
  label: "标签",
  text: "文字内容",
  halign: "水平对齐",
  valign: "垂直对齐",
  labelfont: "标签字体",
  labelcolor: "标签颜色",
  labelloc: "标签位置",
  labelvisible: "显示标签",
  appearance: "外观",
  font: "字体",
  color: "颜色",
  offcolor: "熄灭颜色",
  bg: "背景颜色",
  active: "高电平点亮",
  radix: "显示进制",
  max: "最大计数值",
  ongoal: "溢出时",
  behavior: "计数模式",
  inputs: "输入数量",
  size: "尺寸",
  out: "输出方式",
  output: "输出引脚",
  tristate: "三态",
  pull: "上拉 / 下拉",
  trigger: "触发方式",
  value: "值",
  highDuration: "高电平时长",
  lowDuration: "低电平时长",
  bus: "数据接口",
  Select: "片选电平",
  contents: "存储内容",
};
export const optionLabels: Record<string, string> = {
  "Unsigned Decimal": "十进制（无符号）",
  "Signed Decimal": "十进制（有符号）",
  Binary: "二进制",
  Octal: "八进制",
  Hexadecimal: "十六进制",
  "Wrap around": "回绕",
  "Old behavior": "旧版",
  "New behavior": "新版",
  East: "向东",
  West: "向西",
  North: "向北",
  South: "向南",
  Center: "居中",
  Yes: "是",
  No: "否",
  "Rising Edge": "上升沿",
  "Falling Edge": "下降沿",
  "High Level": "高电平",
  "Low Level": "低电平",
  Base: "基线",
  Top: "顶部",
  Bottom: "底部",
  Left: "左对齐",
  Right: "右对齐",
  Narrow: "窄",
  Medium: "中",
  Wide: "宽",
  Unchanged: "不变",
  "Pull Up": "上拉",
  "Pull Down": "下拉",
  "Separate load and store ports": "分离读写端口",
  "One synchronous load/store port": "单端口同步读写",
  "One asynchronous load/store port": "单端口异步读写",
};
/** Parts by their native factory names, as `.circ` files and the catalog
 * name them (some differ from the English display names). */
export const componentLabels: Record<string, string> = {
  Pin: "引脚",
  Splitter: "分线器",
  Probe: "探针",
  Tunnel: "隧道",
  Clock: "时钟",
  Constant: "常量",
  Power: "电源",
  Ground: "接地",
  Transistor: "晶体管",
  "Transmission Gate": "传输门",
  "Pull Resistor": "上拉 / 下拉电阻",
  "Bit Extender": "位扩展器",
  "NOT Gate": "非门",
  "AND Gate": "与门",
  "OR Gate": "或门",
  "NAND Gate": "与非门",
  "NOR Gate": "或非门",
  "XOR Gate": "异或门",
  "XNOR Gate": "同或门",
  Buffer: "缓冲器",
  "Controlled Buffer": "三态缓冲器",
  "Controlled Inverter": "受控反相器",
  Multiplexer: "多路选择器",
  Demultiplexer: "多路分配器",
  Decoder: "译码器",
  Encoder: "编码器",
  "Priority Encoder": "优先编码器",
  BitSelector: "位选择器",
  Adder: "加法器",
  Subtractor: "减法器",
  Multiplier: "乘法器",
  Divider: "除法器",
  Negator: "取负器",
  Comparator: "比较器",
  Shifter: "移位器",
  BitAdder: "位计数器",
  Register: "寄存器",
  Counter: "计数器",
  "D Flip-Flop": "D 触发器",
  "T Flip-Flop": "T 触发器",
  "J-K Flip-Flop": "JK 触发器",
  "S-R Flip-Flop": "SR 触发器",
  "Shift Register": "移位寄存器",
  RAM: "RAM",
  ROM: "ROM",
  Random: "随机数发生器",
  Button: "按钮",
  LED: "LED",
  RGBLed: "RGB LED",
  "7-Segment Display": "七段数码管",
  "Hex Digit Display": "十六进制数码管",
  DotMatrix: "LED 点阵",
  Keyboard: "键盘",
  TTY: "终端",
  Text: "文字",
  "7400": "7400 四路二输入与非门",
  "7402": "7402 四路二输入或非门",
  "7404": "7404 六路反相器",
  "7408": "7408 四路二输入与门",
  "7432": "7432 四路二输入或门",
  "7447": "7447 BCD 七段译码器",
  "7485": "7485 四位比较器",
  "7486": "7486 四路二输入异或门",
  "74125": "74125 四路三态缓冲器",
  "74165": "74165 八位并入串出移位寄存器",
  "74283": "74283 四位全加器",
  "747266": "747266 四路二输入同或门",
  POR: "上电复位",
  ProgrammableGenerator: "可编程信号发生器",
  "Odd Parity": "奇校验",
  "Even Parity": "偶校验",
  DisplayDecoder: "七段译码器",
  BitFinder: "位查找器",
  PlaRom: "PLA ROM",
  Switch: "开关",
  DipSwitch: "拨码开关",
  Slider: "滑块",
  Joystick: "摇杆",
  Buzzer: "蜂鸣器",
  "Digital Oscilloscope": "数字示波器",
};
/** The built-in libraries by their native names, as the palette groups them. */
export const libraryLabels: Record<string, string> = {
  TTL: "74 系列 · TTL",
  Wiring: "线路",
  Gates: "逻辑门",
  Plexers: "复用器",
  Arithmetic: "运算器",
  Memory: "存储器",
  "I/O": "输入/输出",
  Base: "基本",
};
export const isAppearanceProperty = (name: string) =>
  /^(labelfont|labelcolor|labelloc|color|font|labelvisible|appearance)$/.test(
    name,
  );

// A file library can have the same name and even the same tools as a
// built-in library. Only the descriptor behind the document id identifies it.
export function libraryDescriptor(
  doc: Pick<Document, "libraries">,
  id: string | null,
) {
  return doc.libraries.find((lib) => lib.id === id)?.descriptor;
}
export function builtinName(descriptor?: string) {
  const name = descriptor?.startsWith("#") ? descriptor.slice(1) : "";
  return Object.hasOwn(libraryLabels, name) ? name : undefined;
}
export function externalSuffix(id: string | null, descriptor?: string) {
  return descriptor && /^(file|jar)#/.test(descriptor) ? " · 外部库 " + id : "";
}
export function componentLabel(doc: Document, component: Component) {
  if (isDisplay(component)) return CUSTOM_PANEL_LABEL;
  const { library, name } = component;
  const descriptor = libraryDescriptor(doc, library);
  if (
    descriptor === "#I/O" &&
    name === "DotMatrix" &&
    component.attributes?.vibePicture
  )
    return "图片显示器";
  if (builtinName(descriptor) && Object.hasOwn(componentLabels, name))
    return componentLabels[name];
  return name + externalSuffix(library, descriptor);
}
