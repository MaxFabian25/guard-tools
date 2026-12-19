#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { program } from "./program.ts";
import { Effect } from "effect";

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
