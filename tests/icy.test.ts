import { describe, expect, it } from "vitest";
import { IcyParser, parseStreamTitle } from "../src/stream/icy.js";

function buildMetaBlock(text: string): Buffer {
  if (!text) return Buffer.from([0]);
  const raw = Buffer.from(text, "utf8");
  const blocks = Math.ceil(raw.length / 16);
  const out = Buffer.alloc(1 + blocks * 16);
  out[0] = blocks;
  raw.copy(out, 1);
  return out;
}

describe("parseStreamTitle", () => {
  it("extrai StreamTitle corretamente", () => {
    expect(parseStreamTitle("StreamTitle='Legião Urbana - Tempo Perdido';StreamUrl='';")).toBe(
      "Legião Urbana - Tempo Perdido",
    );
    expect(parseStreamTitle("StreamTitle='Rock'n'Roll';")).toBe("Rock'n'Roll");
    expect(parseStreamTitle("StreamTitle='';")).toBeNull();
  });
});

describe("IcyParser", () => {
  it("separa áudio e metadados com bloco vazio e chunks de 1 byte", async () => {
    const titles: string[] = [];
    const audioOut: Buffer[] = [];
    const parser = new IcyParser({
      metaint: 5,
      onTitle: (t) => titles.push(t),
    });

    parser.on("data", (chunk: Buffer) => audioOut.push(chunk));

    const audio1 = Buffer.from("ABCDE");
    const meta1 = buildMetaBlock("StreamTitle='Faixa 1';");
    const audio2 = Buffer.from("12345");
    const metaEmpty = buildMetaBlock("");
    const audio3 = Buffer.from("XYZ");

    const full = Buffer.concat([audio1, meta1, audio2, metaEmpty, audio3]);

    // Feed 1 byte at a time to stress-test chunk splitting across length & metadata payload
    for (let i = 0; i < full.length; i += 1) {
      parser.write(full.subarray(i, i + 1));
    }
    parser.end();

    await new Promise<void>((resolve) => parser.once("end", resolve));

    expect(Buffer.concat(audioOut).toString("utf8")).toBe("ABCDE12345XYZ");
    expect(titles).toEqual(["Faixa 1"]);
  });

  it("processa múltiplos blocos de metadados no mesmo chunk", async () => {
    const titles: string[] = [];
    const audioOut: Buffer[] = [];
    const parser = new IcyParser({
      metaint: 4,
      onTitle: (t) => titles.push(t),
    });
    parser.on("data", (chunk: Buffer) => audioOut.push(chunk));

    const combined = Buffer.concat([
      Buffer.from("AAAA"),
      buildMetaBlock("StreamTitle='Primeira';"),
      Buffer.from("BBBB"),
      buildMetaBlock("StreamTitle='Segunda';"),
      Buffer.from("CC"),
    ]);

    parser.end(combined);
    await new Promise<void>((resolve) => parser.once("end", resolve));

    expect(Buffer.concat(audioOut).toString("utf8")).toBe("AAAABBBBCC");
    expect(titles).toEqual(["Primeira", "Segunda"]);
  });
});
