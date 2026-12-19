sh -c "$(bun -e 'console.log((await Bun.stdin.json()).tool_input.command)')"
