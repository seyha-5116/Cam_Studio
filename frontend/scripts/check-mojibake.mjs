import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const extensions = new Set([".ts", ".tsx", ".js", ".jsx", ".json", ".css"]);
const markers = ["áž", "Ã", "Â", "â€™", "â€œ", "â€", "ï¿½", "�"];
const failures = [];

function walk(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory() && ["node_modules", ".next", ".git"].includes(entry.name)) continue;
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      walk(path);
      continue;
    }
    if (entry.name.endsWith(".bak")) continue;
    const extension = entry.name.slice(entry.name.lastIndexOf("."));
    if (!extensions.has(extension)) continue;
    const content = readFileSync(path, "utf8");
    const found = markers.filter((marker) => content.includes(marker));
    if (found.length) failures.push(`${relative(root, path)}: ${found.join(", ")}`);
  }
}

walk(root);
if (failures.length) {
  console.error(`Possible mojibake found:\n${failures.join("\n")}`);
  process.exitCode = 1;
} else {
  console.log("UTF-8/mojibake check passed.");
}
