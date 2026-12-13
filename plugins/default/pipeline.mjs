// Advanced mode scan for code no other plugin covers. It documents the major
// language only. Code in other languages is listed as not read.

import { sourceScan } from '../../tools/source-scan.mjs';

export const { pickFiles, scan, preview, skipPage, homeCounts, usesLimits } = sourceScan({ majorOnly: true });
