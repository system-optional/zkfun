export type StaticToolPaths = { dir: string; jdk: string; aapt2: string; apksigner: string; dx: string; zipalign: string; javac: string; keytool: string; androidJar: string };
export function staticToolPaths(dir?: string): StaticToolPaths;
export function checkOssBuildTools(paths: StaticToolPaths): string[];
export const ROOT: string;
