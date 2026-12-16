import { greet } from "./greet.js";
import { VERSION } from "./version.js";

export function main(): string {
  return `${greet("world")} v${VERSION}`;
}
