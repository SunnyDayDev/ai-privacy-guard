import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { isAbsolute } from "node:path";
import { realpath } from "node:fs/promises";
import { hostContract } from "./contract.ts";
import { execute, hookStatus } from "./guard.ts";

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    async hooks({ path, operation }) {
      if (!isAbsolute(path) || (await realpath(path)) !== path)
        throw new Error("Invalid environment");
      const result = await execute(
        operation === "status" ? ["status"] : ["init", operation],
        "",
        path,
        5000,
      );
      return hookStatus.parse(result.body);
    },
  },
});
