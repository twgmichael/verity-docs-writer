// Applies the safety limits to the files several scans will read, so the file count is
// shared by the whole run and not given again to each scan. Each group of files has a
// priority; the lowest number is read first, so a limit cuts the last groups.
//
// groups: [{ group, priority, files: [{ relPath, bytes }] }]. The result has the same
// shape as a source scan's pick: files to read, files over the count, files too large.

export function planLimits(groups, limits) {
  const picked = { files: [], overCount: [], tooLarge: [] };
  const ordered = [...groups].sort((a, b) => a.priority - b.priority);
  for (const { group, files } of ordered) {
    for (const f of files) {
      const file = { ...f, group };
      if (f.bytes > limits.fileKb * 1024) picked.tooLarge.push(file);
      else if (picked.files.length >= limits.files) picked.overCount.push(file);
      else picked.files.push(file);
    }
  }
  return picked;
}

// The files left out by the limits, as "not read" entries that say why.
export function cutEntries(picked, limits) {
  return [
    ...picked.tooLarge.map((f) => ({ path: f.relPath, group: f.group, reason: `over the ${limits.fileKb} KB file limit` })),
    ...picked.overCount.map((f) => ({ path: f.relPath, group: f.group, reason: `over the ${limits.files} file limit` })),
  ];
}
