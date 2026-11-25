import { ZipArchive } from "archiver";
import { PassThrough, Readable } from "stream";
import { collections, NodeDoc } from "../db";
import { createContentStream } from "./engine";
import { resolveEffectiveDownloadRestrictedMap } from "../nodes/repo";

export async function createZipStream(rootNode: NodeDoc, signal?: AbortSignal): Promise<Readable> {
  const archive = new (ZipArchive as any)({ zlib: { level: 6 } });
  const passThrough = new PassThrough();
  const abortController = new AbortController();
  let activeFileStream: Readable | null = null;
  let aborted = Boolean(signal?.aborted);

  const handleAbort = () => {
    if (aborted) return;
    aborted = true;
    abortController.abort();
    if (activeFileStream) {
      activeFileStream.destroy();
      activeFileStream = null;
    }
    try {
      archive.abort?.();
    } catch {}
  };

  signal?.addEventListener("abort", handleAbort, { once: true });
  passThrough.once("close", handleAbort);
  archive.on("error", (err: Error) => {
    handleAbort();
    if (!passThrough.destroyed) {
      passThrough.destroy(err);
    }
  });
  archive.pipe(passThrough);

  const nodesCol = await collections.nodes();

  const waitStreamDrain = (nodeStream: Readable): Promise<void> =>
    new Promise((resolve, reject) => {
      if (aborted || passThrough.destroyed) {
        nodeStream.destroy();
        resolve();
        return;
      }
      const cleanupListeners = () => {
        nodeStream.off("end", onDone);
        nodeStream.off("close", onDone);
        nodeStream.off("error", onErr);
      };
      const onDone = () => {
        cleanupListeners();
        if (activeFileStream === nodeStream) activeFileStream = null;
        resolve();
      };
      const onErr = (err: Error) => {
        cleanupListeners();
        if (activeFileStream === nodeStream) activeFileStream = null;
        reject(err);
      };
      nodeStream.once("end", onDone);
      nodeStream.once("close", onDone);
      nodeStream.once("error", onErr);
    });

  const addNodeToZip = async (node: NodeDoc, relativePath: string, skipCheck = false) => {
    if (aborted || passThrough.destroyed) return;

    if (!skipCheck) {
      const restrictedMap = await resolveEffectiveDownloadRestrictedMap([node]);
      if (restrictedMap.get(node._id.toString())?.effective) {
        return;
      }
    }

    if (aborted || passThrough.destroyed) return;

    if (node.type === "folder") {
      const children = await nodesCol
        .find({ parentId: node._id, status: "ready" })
        .toArray();
      const childRestrictions = await resolveEffectiveDownloadRestrictedMap(children);

      for (const child of children) {
        if (aborted || passThrough.destroyed) return;
        if (childRestrictions.get(child._id.toString())?.effective) {
          continue;
        }
        const childPath = relativePath ? `${relativePath}/${child.name}` : child.name;
        await addNodeToZip(child, childPath, true);
      }
    } else {
      if (node.size === 0) {
        archive.append(Buffer.alloc(0), { name: relativePath });
      } else {
        const readableWeb = await createContentStream({
          node,
          start: 0,
          end: node.size - 1,
          signal: abortController.signal,
        });

        if (aborted || passThrough.destroyed) {
          readableWeb.cancel().catch(() => {});
          return;
        }

        const nodeReadable = Readable.fromWeb(readableWeb as any);
        activeFileStream = nodeReadable;
        const donePromise = waitStreamDrain(nodeReadable);
        archive.append(nodeReadable, { name: relativePath });
        await donePromise;
      }
    }
  };

  (async () => {
    try {
      if (rootNode.type === "folder") {
        await addNodeToZip(rootNode, "");
      } else {
        await addNodeToZip(rootNode, rootNode.name);
      }
      if (!aborted && !passThrough.destroyed) {
        await archive.finalize();
      }
    } catch (err) {
      handleAbort();
      if (!passThrough.destroyed) {
        passThrough.destroy(err as Error);
      }
    } finally {
      signal?.removeEventListener("abort", handleAbort);
    }
  })();

  return passThrough;
}
