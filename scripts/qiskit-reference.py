# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: Copyright 2027 OpenQL Project

"""Regenerate committed numerical references with Qiskit, without importing zxcjs.

Install scripts/requirements-qiskit.txt, then run python3 scripts/qiskit-reference.py.
Matrices include global phase. Reversing the Qiskit wires makes qubit 0 the most
significant bit, as in zxcjs:
https://quantum.cloud.ibm.com/docs/en/qiskit/bit-ordering
"""

import json
import math
from fractions import Fraction
from pathlib import Path

import numpy
import qiskit
from qiskit import QuantumCircuit
from qiskit.circuit.library import PhaseGate, UGate, XGate
from qiskit.quantum_info import Operator


def gate(name, qubits, angles=()):
    return {"name": name, "qubits": qubits,
            "angles": [[str(n), str(d)] for n, d in angles]}


def apply(circuit, item):
    name, qubits = item["name"], item["qubits"]
    angles = [float(Fraction(int(n), int(d))) * math.pi for n, d in item["angles"]]
    if name == "mcx":
        circuit.append(XGate().control(len(qubits) - 1) if len(qubits) > 1 else XGate(), qubits)
    elif name == "mcp":
        circuit.append(PhaseGate(angles[0]).control(len(qubits) - 1)
                       if len(qubits) > 1 else PhaseGate(angles[0]), qubits)
    elif name == "cu3":
        circuit.append(UGate(*angles).control(), qubits)
    elif name == "u3":
        circuit.append(UGate(*angles), qubits)
    elif name == "u2":
        circuit.append(UGate(math.pi / 2, *angles), qubits)
    else:
        getattr(circuit, name)(*angles, *qubits)


def reference(name, qubits, gates, quipper=None):
    circuit = QuantumCircuit(qubits)
    for item in gates:
        apply(circuit, item)
    matrix = Operator(circuit.reverse_bits()).data
    # Columns contain interleaved real and imaginary parts of the output vector.
    columns = [[component for value in matrix[:, column]
                for component in (float(value.real), float(value.imag))]
               for column in range(2 ** qubits)]
    result = {"name": name, "qubits": qubits, "gates": gates, "columns": columns}
    if quipper is not None:
        result["quipper"] = quipper
    return result


def main():
    cases = []
    shapes = [
        ("id x y z h s sdg t tdg sx sxdg", 1, 0),
        ("p rx ry rz", 1, 1), ("u2", 1, 2), ("u3", 1, 3),
        ("cx cy cz ch csx swap", 2, 0),
        ("crx cry crz rxx rzz", 2, 1), ("cu3", 2, 3), ("cu", 2, 4),
        ("cswap", 3, 0), ("mcx", 1, 0), ("mcx", 3, 0), ("mcx", 4, 0),
        ("mcp", 1, 1), ("mcp", 2, 1), ("mcp", 3, 1), ("mcp", 4, 1),
    ]
    angles = [(1, 3), (-5, 7), (9, 4), (2, 5)]
    for names, qubits, count in shapes:
        orders = [list(range(qubits))]
        if qubits > 1:
            orders.append(list(reversed(orders[0])))
        for name in names.split():
            for order in orders:
                cases.append(reference(f"{name}_{qubits}_{''.join(map(str, order))}", qubits,
                                       [gate(name, order, angles[:count])]))

    cases.append(reference("mixed_global_phase_and_controls", 3, [
        gate("h", [2]), gate("ry", [0], [(1, 3)]), gate("cx", [2, 0]),
        gate("cu", [0, 1], angles), gate("rxx", [1, 2], [(-2, 7)]),
        gate("swap", [0, 2]), gate("mcp", [2, 0, 1], [(3, 5)]),
    ]))
    cases.append(reference("exact_clifford_t", 2, [
        gate("h", [0]), gate("t", [1]), gate("cx", [0, 1]), gate("s", [0]),
    ]))

    # The source text and its Qiskit operations are specified independently of the reader.
    for name, qgate in [("X", "x"), ("Y", "y"), ("Z", "z"), ("H", "h"),
                        ("S", "s"), ("T", "t"), ("V", "sx")]:
        inverse = {"s": "sdg", "t": "tdg", "sx": "sxdg"}.get(qgate, qgate)
        cases.append(reference(f"quipper_{name}_adjoint", 1, [gate(inverse, [0])],
                               f'Inputs: 7:Qbit\nQGate["{name}"]*(7)\nOutputs: 7:Qbit'))
    for name, qgate in [("not", "cx"), ("Y", "cy"), ("Z", "cz"), ("H", "ch")]:
        cases.append(reference(f"quipper_negative_{name}", 2,
                               [gate("x", [0]), gate(qgate, [0, 1]), gate("x", [0])],
                               f'Inputs: 3:Qbit, 9:Qbit\nQGate["{name}"](9) with controls=[-3]\nOutputs: 3:Qbit, 9:Qbit'))
    for name, denominator in [("Z", 1), ("S", 2), ("T", 4)]:
        cases.append(reference(f"quipper_multi_{name}_adjoint", 3,
                               [gate("mcp", [0, 1, 2], [(-1, denominator)])],
                               f'Inputs: 3:Qbit, 5:Qbit, 9:Qbit\nQGate["{name}"]*(9) with controls=[+3,+5]\nOutputs: 3:Qbit, 5:Qbit, 9:Qbit'))
    cases.append(reference("quipper_controlled_swap", 3, [gate("cswap", [1, 2, 0])],
                           'Inputs: 3:Qbit, 5:Qbit, 9:Qbit\nQGate["swap"](9,3) with controls=[+5]\nOutputs: 3:Qbit, 5:Qbit, 9:Qbit'))
    cases.append(reference("quipper_negative_toffoli", 3,
                           [gate("x", [0]), gate("mcx", [0, 1, 2]), gate("x", [0])],
                           'Inputs: 3:Qbit, 5:Qbit, 9:Qbit\nQGate["not"](9) with controls=[-3,+5]\nOutputs: 3:Qbit, 5:Qbit, 9:Qbit'))
    cases.append(reference("quipper_repeated_subroutine", 2,
                           [gate("cx", [1, 0]), gate("h", [1])] * 2,
                           'Inputs: 0:Qbit, 1:Qbit\nSubroutine(x2)["S"] (1,0) -> (1,0)\nOutputs: 0:Qbit, 1:Qbit\nSubroutine: "S"\nInputs: 4:Qbit, 6:Qbit\nQGate["not"](6) with controls=[+4]\nQGate["H"](4)\nOutputs: 4:Qbit, 6:Qbit'))
    for axis in "XYZ":
        value = math.pi / 8
        for controlled in (False, True):
            qubits = 2 if controlled else 1
            qgate = ("cr" if controlled else "r") + axis.lower()
            source = (f'Inputs: 0:Qbit{", 1:Qbit" if controlled else ""}\n'
                      f'QRot["exp(-i%{axis})",{value}]*(0)'
                      f'{" with controls=[+1]" if controlled else ""}\n'
                      f'Outputs: 0:Qbit{", 1:Qbit" if controlled else ""}')
            cases.append(reference(f"quipper_{qgate}_adjoint", qubits,
                                   [gate(qgate, [1, 0] if controlled else [0], [(-1, 4)])], source))

    output = {"generator": {"qiskit": qiskit.__version__, "numpy": numpy.__version__},
              "convention": "qubit 0 is most significant; columns include global phase",
              "cases": cases}
    target = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "qiskit.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(output, indent=2, allow_nan=False) + "\n", encoding="utf8")


if __name__ == "__main__":
    main()
