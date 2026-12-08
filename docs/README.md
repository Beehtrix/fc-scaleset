# Design: one controller, many servers

> Status: **proposed**. None of this is implemented yet. The code still runs
> one scale set per process on one server, as the [README](../README.md)
> describes.

fc-scaleset becomes two programs in one binary. A **controller** runs every
scale set, each in its own goroutine, and decides which server boots each
runner. An **agent** on every server sets the host up, pulls the guest images
and runs the microVMs. Agents connect out to the controller and watch it for
work, the way a Kubernetes kubelet watches the API server. State lives in one
SQLite file next to the controller. An optional web UI in the controller shows
the servers, scale sets, runners, jobs and the cluster's health.

Read the documents in order. Each starts with a short summary.

| Document | Covers |
|---|---|
| [Overview](design/01-overview.md) | Goals, the parts, how a job flows through them, key decisions |
| [Controller](design/02-controller.md) | Config file, scale set workers, runner lifecycle, scheduling, servers |
| [Agent](design/03-agent.md) | Host setup, images, microVMs, what an agent does on its own |
| [Agent protocol](design/04-agent-protocol.md) | Join, watch over long polls, status reports, TLS |
| [Storage](design/05-storage.md) | SQLite, schema, sqlc and goose, backups |
| [Web UI and metrics](design/06-web-ui.md) | Password login, JSON API, the React app, stats, Prometheus |
| [Failures](design/07-failures.md) | What happens when each part breaks, and how it recovers |
| [Security](design/08-security.md) | Trust boundaries, where secrets live, tokens |
| [Runner images](design/09-runner-images.md) | The runner contract any image meets, the artifact, building and testing your own |
| [GHE.com and GHES](design/10-github-enterprise.md) | Scale sets on GHE.com and GitHub Enterprise Server: URLs, credentials, private CAs and networks |
| [Migration and plan](design/11-migration-and-plan.md) | Moving from the single service, build order, open questions |

The diagrams are SVGs generated from code in [diagrams/src](diagrams/src);
its [README](diagrams/src/README.md) explains how to change them.
