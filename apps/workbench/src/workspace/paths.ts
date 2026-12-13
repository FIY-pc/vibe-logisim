const comparable = (path: string) =>
  path.replace(/^\\\\\?\\/, "").replaceAll("\\", "/");
/** Windows paths compare without case; the host may add a verbatim prefix. */
export const samePath = (a: string, b: string) => {
  const [x, y] = [comparable(a), comparable(b)];
  return /^[a-z]:\//i.test(x) ? x.toLowerCase() === y.toLowerCase() : x === y;
};
/** Whether `file` lies in `folder`, compared like `samePath`. */
export const within = (folder: string, file: string) => {
  let [f, p] = [comparable(folder).replace(/\/+$/, ""), comparable(file)];
  if (/^[a-z]:\//i.test(f)) [f, p] = [f.toLowerCase(), p.toLowerCase()];
  return p.startsWith(f + "/");
};
