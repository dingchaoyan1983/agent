import { toBlocks, type Part, type ToolPart } from "./reply.ts";

const EDIT_TOOLS = new Set(["edit", "write"]);
const TOOL_STATUS: Record<ToolPart["status"], string> = { running: "进行中", done: "完成", failed: "失败" };

const lineClass = (line: string) =>
  line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : undefined;

function Diff({ patch }: { patch: string }) {
  return (
    <pre className="diff">
      {patch.split("\n").map((line, i) => (
        <span key={i} className={lineClass(line)}>
          {line}
        </span>
      ))}
    </pre>
  );
}

function PartView({ part }: { part: Part }) {
  if (part.kind === "tool") {
    return (
      <div className="tool">
        <div>
          {part.name} · {TOOL_STATUS[part.status]}
          {part.error && `：${part.error}`}
        </div>
        {part.patches.map((patch, i) => (
          <Diff key={i} patch={patch} />
        ))}
      </div>
    );
  }
  if (part.kind === "reasoning") return <div className="thought">{part.text}</div>;
  return <>{part.text}</>;
}

function WorkGroup({ parts }: { parts: Part[] }) {
  const tools = parts.flatMap((part) => (part.kind === "tool" ? [part] : []));
  const edits = tools.filter((tool) => EDIT_TOOLS.has(tool.name)).length;
  const thoughts = parts.filter((part) => part.kind === "reasoning").length;
  const others = tools.length - edits;
  const summary = [
    edits > 0 && `${edits} 处编辑`,
    thoughts > 0 && `${thoughts} 段思考`,
    others > 0 && `${others} 次工具调用`,
  ]
    .filter(Boolean)
    .join("，");
  return (
    <details className="work">
      <summary>{summary}</summary>
      {parts.map((part, i) => (
        <PartView key={i} part={part} />
      ))}
    </details>
  );
}

export function ReplyBody({ parts }: { parts: Part[] }) {
  return (
    <>
      {toBlocks(parts).map((block, i) =>
        block.kind === "text" ? (
          <span key={i}>{block.text}</span>
        ) : (
          <WorkGroup key={i} parts={block.parts} />
        ),
      )}
    </>
  );
}
