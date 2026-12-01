/**
 * Can this environment bind a loopback port? If not, the socket-using layers
 * report exit 3 ("did not run") — never a pass, never a confusing failure.
 */
import net from "node:net";

export async function canBindLoopback(): Promise<{ ok: true } | { ok: false; reason: string }> {
  const server = net.createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: `${(err as NodeJS.ErrnoException).code ?? ""} ${String(err)}`.trim() };
  } finally {
    await new Promise<void>((r) => (server.listening ? server.close(() => r()) : r()));
  }
}
