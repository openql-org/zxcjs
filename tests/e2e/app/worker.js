// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { compute } from "./compute.js";

compute().then(
  (result) => postMessage(result),
  (error) => postMessage(String(error)),
);
