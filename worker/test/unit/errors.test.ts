import { describe, it, expect } from "vitest";
import { ValidationError, ParseError, StorageError } from "../../src/types/index.js";

describe("Error classes", () => {
  it("ValidationError has statusCode 400 and correct name", () => {
    const err = new ValidationError("bad input");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.statusCode).toBe(400);
    expect(err.name).toBe("ValidationError");
    expect(err.message).toBe("bad input");
  });

  it("ParseError has statusCode 400 and correct name", () => {
    const err = new ParseError("malformed JSONL");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(ParseError);
    expect(err.statusCode).toBe(400);
    expect(err.name).toBe("ParseError");
    expect(err.message).toBe("malformed JSONL");
  });

  it("StorageError has statusCode 500 and correct name", () => {
    const err = new StorageError("D1 write failed");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(StorageError);
    expect(err.statusCode).toBe(500);
    expect(err.name).toBe("StorageError");
    expect(err.message).toBe("D1 write failed");
  });

  it("supports cause via ErrorOptions", () => {
    const cause = new Error("root cause");
    const err = new ParseError("parse failed", { cause });
    expect(err.cause).toBe(cause);
  });
});
