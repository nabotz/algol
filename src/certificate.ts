import { readFile } from "node:fs/promises";
import { generate } from "selfsigned";

export async function proxyCertificate(signal?: AbortSignal) {
  const { cert, private: key } = await generate(
    [{ name: "commonName", value: "Algol local proxy" }],
    {
      keyType: "ec",
      algorithm: "sha256",
      notAfterDate: new Date(Date.now() + 86_400_000),
      extensions: [
        { name: "basicConstraints", cA: false },
        { name: "subjectAltName", altNames: [{ type: 7, ip: "127.0.0.1" }] },
      ],
    },
  );
  const extra = process.env.NODE_EXTRA_CA_CERTS;
  const bundle = extra ? `${cert}\n${await readFile(extra, { encoding: "utf8", signal })}` : cert;
  return { tls: { key, cert }, bundle };
}
