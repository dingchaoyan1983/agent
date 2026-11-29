import { toBlocks, isSubagentPart, type Part, type ToolPart } from "./core/reply.ts";

const EDIT_TOOLS = new Set(["edit", "write"]);
const TOOL_STATUS: Record<ToolPart["status"], string> = { running: "进行中", done: "完成", failed: "失败" };

const lineClass = (line: string) =>
  line.startsWith("+") && !line.startsWith("+++") ? "add" : line.startsWith("-") && !line.startsWith("---") ? "del" : undefined;

const titleCase = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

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

function PartView({
  part,
  running,
  liveSubagentIds,
}: {
  part: Part;
  running: Set<string>;
  liveSubagentIds: Set<string>;
}) {
  if (part.kind === "tool") {
    if (isSubagentPart(part)) {
      const active =
        liveSubagentIds.has(part.id) &&
        (part.status === "running" || (part.subagentSessionID !== undefined && running.has(part.subagentSessionID)));
      return (
        <div className="subagent">
          {active && <span className="spinner" aria-label="运行中" />}↳{" "}
          {part.agent ? titleCase(part.agent) : "Subagent"} {TOOL_STATUS[active ? "running" : part.status]}
          {part.description && ` · ${part.description}`}
          {part.error && `：${part.error}`}
        </div>
      );
    }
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

function WorkGroup({ parts, running, liveSubagentIds }: { parts: Part[]; running: Set<string>; liveSubagentIds: Set<string> }) {
  const tasks = parts.filter((part): part is ToolPart => isSubagentPart(part));
  const rest: Part[] = parts.filter((part) => !isSubagentPart(part));
  const tools = rest.flatMap((part) => (part.kind === "tool" ? [part] : []));
  const edits = tools.filter((tool) => EDIT_TOOLS.has(tool.name)).length;
  const thoughts = rest.filter((part) => part.kind === "reasoning").length;
  const others = tools.length - edits;
  const summary = [
    edits > 0 && `${edits} 处编辑`,
    thoughts > 0 && `${thoughts} 段思考`,
    others > 0 && `${others} 次工具调用`,
  ]
    .filter(Boolean)
    .join("，");
  return (
    <>
      {tasks.map((part) => (
        <PartView key={part.id} part={part} running={running} liveSubagentIds={liveSubagentIds} />
      ))}
      {rest.length > 0 && (
        <details className="work">
          <summary>{summary}</summary>
          {rest.map((part, i) => (
            <PartView key={i} part={part} running={running} liveSubagentIds={liveSubagentIds} />
          ))}
        </details>
      )}
    </>
  );
}

export function ReplyBody({
  parts,
  running,
  liveSubagentIds,
}: {
  parts: Part[];
  running: Set<string>;
  liveSubagentIds: Set<string>;
}) {
  const blocks = toBlocks(parts);
  return (
    <>
      {blocks.map((block, i) =>
        block.kind === "text" ? (
          <span key={i}>{block.text}</span>
        ) : (
          <WorkGroup key={i} parts={block.parts} running={running} liveSubagentIds={liveSubagentIds} />
        ),
      )}
    </>
  );
}
