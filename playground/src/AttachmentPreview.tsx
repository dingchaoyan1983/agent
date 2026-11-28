import { useEffect, useState } from "react";

type Body = { kind: "image"; src: string } | { kind: "text"; text: string; truncated: boolean } | { kind: "error"; message: string };

export function AttachmentPreview({
  name,
  url,
  downloadUrl,
  onClose,
}: {
  name: string;
  url: string;
  downloadUrl: string;
  onClose: () => void;
}) {
  const [body, setBody] = useState<Body | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    fetch(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          setBody({ kind: "error", message: res.status === 415 ? "该附件不支持预览，请下载查看" : `加载失败（${res.status}）` });
          return;
        }
        if (res.headers.get("content-type")?.startsWith("image/")) {
          objectUrl = URL.createObjectURL(await res.blob());
          setBody({ kind: "image", src: objectUrl });
          return;
        }
        setBody({ kind: "text", text: await res.text(), truncated: res.headers.get("x-preview-truncated") === "true" });
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setBody({ kind: "error", message: String(err) });
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);

  return (
    <div className="preview" role="dialog" aria-label={name}>
      <div className="preview-head">
        <strong>{name}</strong> <a href={downloadUrl} download={name}>下载</a>{" "}
        <button type="button" onClick={onClose}>
          关闭
        </button>
      </div>
      {body === null && <p>加载中…</p>}
      {body?.kind === "image" && <img src={body.src} alt={name} />}
      {body?.kind === "text" && (
        <>
          <pre>{body.text}</pre>
          {body.truncated && <p>内容过长，仅显示前 100 KB，完整内容请下载。</p>}
        </>
      )}
      {body?.kind === "error" && <p role="alert">{body.message}</p>}
    </div>
  );
}
