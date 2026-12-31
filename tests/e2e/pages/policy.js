// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

import { Circuit, init, optimize } from "/node_modules/@zxcjs/zxcjs/dist/index.js";

await init();
const { tCount } = optimize.basicGates(new Circuit(3).add("mcx", [0, 1, 2]));
document.getElementById("result").textContent = `T count ${tCount}`;
