// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

// The part of `node:assert/strict` that the examples use, for browsers.

/** The value as text, in which numbers, `bigint`, -0, maps and missing entries stay different. */
function text(value) {
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "string") return JSON.stringify(value);
  if (Object.is(value, -0)) return "-0";
  if (value === null || typeof value !== "object") return String(value);
  if (value instanceof Map) return `Map ${text([...value])}`;
  if (Array.isArray(value)) return `[${value.map(text).join()}]`;
  const names = Object.keys(value).sort();
  return `{${names.map((name) => `${name}:${text(value[name])}`).join()}}`;
}

export default function assert(value, message = `${value} is not true`) {
  if (!value) throw new Error(message);
}
assert.equal = (a, b) => assert(Object.is(a, b), `${text(a)} is not ${text(b)}`);
assert.deepEqual = (a, b) => assert(text(a) === text(b), `${text(a)} is not ${text(b)}`);
assert.throws = (action, matches) => {
  let thrown;
  try {
    action();
  } catch (error) {
    thrown = error;
  }
  assert(thrown !== undefined, "nothing was thrown");
  assert(matches(thrown), `unexpected error: ${thrown}`);
};
