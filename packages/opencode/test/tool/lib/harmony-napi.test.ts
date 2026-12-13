import { afterEach, describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { callHarmonyNapiTool } from "../../../src/tool/lib/harmony_napi"
import { tmpdir } from "../../fixture/fixture"

const previousCltPath = process.env.DEVECO_CLI_CLT_PATH
const previousDevecoHome = process.env.DEVECO_HOME

afterEach(() => {
  if (previousCltPath === undefined) delete process.env.DEVECO_CLI_CLT_PATH
  else process.env.DEVECO_CLI_CLT_PATH = previousCltPath
  if (previousDevecoHome === undefined) delete process.env.DEVECO_HOME
  else process.env.DEVECO_HOME = previousDevecoHome
})

describe("harmony_napi native bridge", () => {
  // Regression test: the bridge used to load at module import time. There is
  // no Linux build of @deveco-codegenie/mcp-bridge, so importing this module
  // crashed the whole CLI on Linux before it could even show --help.
  test("imports without the native mcp-bridge module", async () => {
    const mod = await import("../../../src/tool/lib/harmony_napi")
    expect(typeof mod.listTools).toBe("function")
    expect(typeof mod.callHarmonyNapiTool).toBe("function")
  })

  test("reports the missing native bridge only when UI verification runs", async () => {
    if (process.platform !== "linux") return
    await using tmp = await tmpdir()
    const home = path.join(tmp.path, "command-line-tools")
    const node = path.join(home, "tool", "node", "bin", "node")
    await fs.mkdir(path.dirname(node), { recursive: true })
    await Bun.write(node, "")
    delete process.env.DEVECO_HOME
    process.env.DEVECO_CLI_CLT_PATH = home

    await expect(callHarmonyNapiTool({ worktree: tmp.path, toolName: "verify", args: {} })).rejects.toThrow(
      /not available on this platform/,
    )
  })
})
