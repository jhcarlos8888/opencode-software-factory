# Software Factory Native (experimental)

Claude Code is the only coordinator in this pilot. The backend supplies the existing adaptive planner, the isolated persistence ledger, the deterministic auditor hooks and the project-rooted read-only filesystem. The seven agents are advisory. No production writes, external delegation execution, audit certification or automatic global installation are enabled by this plugin. See native/README.md in the source repository.

## Install (user-initiated, reversible)

The build artifact is a local marketplace:

```
claude plugin marketplace add <path-to-repo>/native/dist
/plugin install factory@factory-local
```

Uninstall / rollback:

```
/plugin uninstall factory@factory-local
claude plugin marketplace remove factory-local
```

For temporary, session-scoped validation without touching any configuration:

```
claude --plugin-dir <path-to-repo>/native/dist/factory
```

Nothing in this plugin installs itself, modifies user settings, or accesses the active factory database.
