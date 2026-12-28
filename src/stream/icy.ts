import { Transform, type TransformCallback } from "node:stream";

export function parseStreamTitle(raw: string): string | null {
  const match = /StreamTitle='([\s\S]*?)';/i.exec(raw);
  if (match) {
    return match[1]?.trim() || null;
  }
  const fallback = /StreamTitle='([^']*)'/i.exec(raw);
  if (fallback) {
    return fallback[1]?.trim() || null;
  }
  return null;
}

export interface IcyParserOptions {
  metaint: number;
  onTitle: (title: string) => void;
}

type ParserState = "audio" | "metaLength" | "metaBody";

export class IcyParser extends Transform {
  private readonly metaint: number;
  private readonly onTitle: (title: string) => void;
  private state: ParserState = "audio";
  private bytesRemaining: number;
  private metaChunks: Buffer[] = [];

  constructor(options: IcyParserOptions) {
    super();
    if (!Number.isInteger(options.metaint) || options.metaint <= 0) {
      throw new Error(`icy-metaint inválido: ${options.metaint}`);
    }
    this.metaint = options.metaint;
    this.onTitle = options.onTitle;
    this.bytesRemaining = options.metaint;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    let offset = 0;

    while (offset < chunk.length) {
      if (this.state === "audio") {
        const take = Math.min(this.bytesRemaining, chunk.length - offset);
        if (take > 0) {
          this.push(chunk.subarray(offset, offset + take));
          offset += take;
          this.bytesRemaining -= take;
        }
        if (this.bytesRemaining === 0) {
          this.state = "metaLength";
        }
        continue;
      }

      if (this.state === "metaLength") {
        const lengthByte = chunk[offset] ?? 0;
        offset += 1;
        const metaLen = lengthByte * 16;
        if (metaLen === 0) {
          this.state = "audio";
          this.bytesRemaining = this.metaint;
        } else {
          this.state = "metaBody";
          this.bytesRemaining = metaLen;
          this.metaChunks = [];
        }
        continue;
      }

      // metaBody
      const take = Math.min(this.bytesRemaining, chunk.length - offset);
      this.metaChunks.push(chunk.subarray(offset, offset + take));
      offset += take;
      this.bytesRemaining -= take;

      if (this.bytesRemaining === 0) {
        const raw = Buffer.concat(this.metaChunks).toString("utf8").replaceAll("\0", "");
        this.metaChunks = [];
        const title = parseStreamTitle(raw);
        if (title !== null) {
          this.onTitle(title);
        }
        this.state = "audio";
        this.bytesRemaining = this.metaint;
      }
    }

    callback();
  }
}
