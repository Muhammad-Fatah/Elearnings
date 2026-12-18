export type SafeSendFn = (payload: Record<string, unknown>) => void;

export interface SafeStreamContext {
  send: SafeSendFn;
  isClosed: () => boolean;
}

export function createSafeNdjsonStream(
  handler: (ctx: SafeStreamContext) => Promise<void>
): Response {
  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const send: SafeSendFn = (payload) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(payload) + "\n"));
        } catch {
          closed = true;
        }
      };

      const close = () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // Abaikan jika controller sudah tertutup
        }
      };

      try {
        await handler({
          send,
          isClosed: () => closed,
        });
      } catch (err) {
        console.error("EXTRACT_STREAM_UNHANDLED_ERROR:", err);
        send({
          type: "error",
          error:
            err instanceof Error
              ? err.message
              : "Terjadi kesalahan saat memproses dokumen.",
        });
      } finally {
        close();
      }
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
