import type { ReactNode } from "react";
import { ArrowUpLeft, CircuitBoard } from "lucide-react";
import { Button } from "../design/ui";
import { fullText } from "../shared/Tooltips";
import "./ChatEmpty.css";

const inspect = (selected: boolean) => [
  [
    selected ? "讲解选区" : "讲解电路",
    selected
      ? "讲解选中部分的作用，先从输入和输出说起。"
      : "讲解这个电路，先从输入和输出说起。",
  ],
  [
    "检查接线",
    (selected ? "检查选中部分的接线" : "检查接线") +
      "，指出没有接好或位宽不一致的地方，先不要修改电路。",
  ],
];

function build(inPlace: boolean) {
  const where = inPlace
    ? "在这个空电路里搭一个"
    : "保留已有文件，在工程里新建一个";
  return [
    [
      "搭全加器",
      where + "全加器，输入为 A、B、Cin，输出为 Sum、Cout。用仿真核对真值表。",
    ],
    [
      "搭计数器",
      where +
        "四位二进制计数器，带时钟和复位输入。告诉我怎样单步观察计数变化。",
    ],
  ];
}

/** Keep the same editor mounted as the first message moves it to the bottom. */
export function ChatEmpty({
  first,
  name,
  circuit,
  selected,
  onStart,
  onSuggest,
  children,
}: {
  first: boolean;
  name?: string;
  circuit: "existing" | "empty" | "none";
  selected: boolean;
  onStart?: () => void;
  onSuggest: (text: string) => void;
  children: ReactNode;
}) {
  if (!name)
    return (
      <section className="chat-empty">
        <div className="chat-empty-body">
          <h3>和 AI 一起设计电路</h3>
          <p>新建或打开一个电路，就可以让 AI 帮你搭建、讲解和检查。</p>
          {onStart && <Button onClick={onStart}>新建电路</Button>}
        </div>
      </section>
    );
  const suggestions =
    circuit === "existing" ? inspect(selected) : build(circuit === "empty");
  return (
    <div className={first ? "chat-empty" : "chat-reply"}>
      <div className="chat-empty-body">
        {first && (
          <h3>
            <CircuitBoard size={19} aria-hidden="true" />
            <span {...fullText(name)}>{name}</span>
          </h3>
        )}
        {children}
        {first && (
          <div className="conversation-starters">
            {suggestions.map(([label, prompt]) => (
              <Button
                type="button"
                variant="soft"
                color="gray"
                className="conversation-starter"
                key={label}
                data-tip="填入消息"
                onClick={() => onSuggest(prompt)}
              >
                {label}
                <ArrowUpLeft size={13} aria-hidden="true" />
              </Button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
