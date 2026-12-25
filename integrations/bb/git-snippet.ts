import {
  CompactEncrypt,
  compactDecrypt,
  exportSPKI,
  generateKeyPair,
  importSPKI,
} from "jose";
import { z } from "zod";

const snippet = z
  .object({
    path: z.string().min(1).max(4096),
    line: z.number().int().positive(),
    before: z.string().max(65536),
    value: z.string().min(1).max(65536),
    after: z.string().max(65536),
  })
  .strict();

export type Snippet = z.infer<typeof snippet>;

// Only the host and the requesting panel handle plaintext. A fresh key for
// each click also prevents a delayed reply from opening under another key.
const alg = "ECDH-ES";
const enc = "A256GCM";
export async function sealSnippet(body: unknown, publicKey: string) {
  const result = snippet.safeParse(body);
  if (!result.success) throw new Error("Snippet unavailable");
  const key = await importSPKI(publicKey, alg);
  return new CompactEncrypt(
    new TextEncoder().encode(JSON.stringify(result.data)),
  )
    .setProtectedHeader({ alg, enc })
    .encrypt(key);
}

export async function readSnippet(
  request: (publicKey: string) => Promise<string>,
) {
  const { publicKey, privateKey } = await generateKeyPair(alg);
  const reply = await request(await exportSPKI(publicKey));
  const { plaintext } = await compactDecrypt(reply, privateKey, {
    keyManagementAlgorithms: [alg],
    contentEncryptionAlgorithms: [enc],
  });
  return snippet.parse(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext)),
  );
}
