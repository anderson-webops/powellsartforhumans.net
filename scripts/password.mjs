import { passwordHash } from "../back-end/src/auth.js";

if (process.stdin.isTTY) {
  console.error("Supply the gallery password on standard input through a password manager or hidden prompt.");
  process.exitCode = 1;
} else {
  let password = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    password += chunk;
    if (password.length > 258) throw new Error("Password is too long.");
  }
  console.log(await passwordHash(password.replace(/\r?\n$/, "")));
}
