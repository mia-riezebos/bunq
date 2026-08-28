import { BunqDecodeError } from "../errors.js";

export type BunqWrapped = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const responseItems = (
  value: unknown,
  connectionId: string,
  operation: string,
): readonly BunqWrapped[] => {
  if (!isRecord(value) || !Array.isArray(value.Response)) {
    throw new BunqDecodeError("bunq returned a malformed response envelope", {
      connectionId,
      operation,
    });
  }
  if (!value.Response.every(isRecord)) {
    throw new BunqDecodeError("bunq returned a malformed response item", {
      connectionId,
      operation,
    });
  }
  return value.Response;
};

export const findResponseValue = (
  items: readonly BunqWrapped[],
  key: string,
  connectionId: string,
  operation: string,
): Record<string, unknown> => {
  const wrapper = items.find((item) => key in item);
  const value = wrapper?.[key];
  if (!isRecord(value)) {
    throw new BunqDecodeError(`bunq response omitted ${key}`, { connectionId, operation });
  }
  return value;
};

export const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export const requiredNumber = (
  value: unknown,
  field: string,
  connectionId: string,
  operation: string,
): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new BunqDecodeError(`bunq returned an invalid ${field}`, { connectionId, operation });
  }
  return value;
};
