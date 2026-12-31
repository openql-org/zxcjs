// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { GeoZxError } from "./errors.js";

/** Rejects names that an operation does not have, which are mostly misspelled ones. */
export function checkOptions<Options extends object>(
  options: Options,
  names: readonly (keyof Options)[],
): void {
  for (const name of Object.keys(options)) {
    if (!(names as readonly string[]).includes(name)) {
      const known = names.join(", ");
      throw new GeoZxError("InvalidArgument", `unknown option "${name}"; the options are ${known}`);
    }
  }
}
