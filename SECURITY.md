# Security policy

## Supported versions

Before version 1.0, only the latest published version receives security fixes. A fix is
released as a new version; older versions are not updated.

## Reporting a vulnerability

Do not report a vulnerability in a public issue, pull request, or discussion. Use GitHub's
private reporting instead: fill in the
[report form](https://github.com/openql-org/zxcjs/security/advisories/new), which is also
behind "Report a vulnerability" in the Security tab of the repository. Only the maintainers
can read the report. A vulnerability of the Rust core can also be reported to
[GeoZX](https://github.com/openql-org/geozx/security/advisories/new).

Please include:

- the version or commit, the version of Node.js or of the browser, and the platform;
- the smallest input or program that shows the problem, and the limits that were set;
- what happens, what you expected, and what an attacker could gain.

Say if a tool found the problem or wrote part of the report, and check the report yourself
before you send it. The maintainers work on reports as time permits and cannot promise a
response time. They will tell you whether they accept the report, and agree with you on when
to publish the details and whether to name you.

## What counts as a vulnerability

zxcjs has no dependencies at run time. It uses the network only to load its `.wasm` file, from
the place that `init` is given or from the package. It does not write files or start other
processes.

Programs can use zxcjs to process untrusted circuits and diagrams. These are therefore
vulnerabilities:

- text given to a function of `io` that causes an error with the code `Internal` or an endless
  loop;
- text that uses much more time or memory than the given limits allow;
- text that changes objects outside the result, such as prototypes.

An `Internal` error that needs particular values passed to other functions is a bug for a public
[issue](https://github.com/openql-org/zxcjs/issues). Report it privately if untrusted input can
lead to these values.

The default limits are meant for interactive work. Set smaller limits, such as `maxGates`, and
limit the time and memory of the process, before you process input from strangers. In a browser,
a worker that can be terminated does this. `io.parseGraph` has no such option, so limit the
length of the text that you pass to it.

## Wrong results

A wrong result is a serious bug, but normally not a vulnerability. Examples are a circuit that
is reported as equal but is not, a lost scalar, or an estimate that is presented as exact.
Report it in a public [issue](https://github.com/openql-org/zxcjs/issues) with the input and the
independent calculation that shows the error. If you know of a system whose security depends on
the wrong result, report it privately.
