# Third-party references and dependencies

The dashboard layout and component organization were adapted from the supplied `banking-main` Horizon reference. The original reference is excluded from this repository. Its MIT notice is reproduced below. ExitPulse does not use its banking services, server authentication, or remote promotional images.

```text
MIT License

Copyright (c) 2024 Adrian Hajdin - JS Mastery

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

Solidity source dependencies are fetched separately at the exact revisions in [contracts/dependencies.lock.json](contracts/dependencies.lock.json). OpenZeppelin is MIT; forge-std provides Apache-2.0/MIT terms. The inspected Omni library source headers say `UNLICENSED`; confirm applicable redistribution terms before a public release. This dependency is not vendored into the tracked source tree.

JavaScript dependency versions and integrity hashes are pinned in `pnpm-lock.yaml`; upstream package licenses apply. Lucide provides the interface icons. No external image or font service is required by the application.
