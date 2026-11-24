import { ZipArchive } from "archiver";
import { PassThrough, Readable } from "stream";
import { collections, NodeDoc } from "../db";
import { createContentStream } from "./engine";
import { resolveEffectiveDownloadRestrictedMap } from "../nodes/repo";

export async function createZipStream(rootNode: NodeDoc): Promise<Readable> {
  const archive = new (ZipArchive as any)({ zlib: { level: 6 } });
  const passThrough = new PassThrough();
  archive.pipe(passThrough);

  const nodesCol = await collections.nodes();

  const addNodeToZip = async (node: NodeDoc, relativePath: string, skipCheck = false) => {
    if (!skipCheck) {
      const restrictedMap = await resolveEffectiveDownloadRestrictedMap([node]);
      if (restrictedMap.get(node._id.toString())?.effective) {
        return;
      }
    }

    if (node.type === "folder") {
      const children = await nodesCol
        .find({ parentId: node._id, status: "ready" })
        .toArray();
      const childRestrictions = await resolveEffectiveDownloadRestrictedMap(children);

      for (const child of children) {
        if (childRestrictions.get(child._id.toString())?.effective) {
          continue;
        }
        const childPath = relativePath ? `${relativePath}/${child.name}` : child.name;
        await addNodeToZip(child, childPath, true);
      }
    } else {
      // Decrypt and stream file
      if (node.size === 0) {
        archive.append(Buffer.alloc(0), { name: relativePath });
      } else {
        const readableWeb = await createContentStream({
          node,
          start: 0,
          end: node.size - 1,
        });

        // Convert ReadableStream to Node Readable
        const nodeReadable = Readable.fromWeb(readableWeb as any);
        archive.append(nodeReadable, { name: relativePath });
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
      await archive.finalize();
    } catch (err) {
      passThrough.destroy(err as Error);
    }
  })();

  return passThrough;
}
