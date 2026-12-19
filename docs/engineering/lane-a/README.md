# Privatica Home · Lane A engineering handoff

**Revision 1 · A1–A7 · planning only**

Source [4d571430](https://github.com/lookmanrays/umbrel-prvtc/tree/4d57143001373f936bff597a316fe07a7fe8838d) · local branch `planning/lane-a-engineering` · [A7 disposition](A7.md)

The first result to ship is a correct app address with external publication off by default, working protected launch and one Owner whose public session cannot administer the server. Prepare working household SSO in parallel. Use the same identity contract for native backup and restore, without waiting for every household feature.

## Start here

1. Read [source and decisions](BASELINE.md) and [authority boundaries](CONTRACTS.md). Preserve accepted data, existing private recovery and ordinary clients.
2. Select a result in [delivery](DELIVERY.md). Use its Work links to open the owning SDD. Check the linked [requirements](REQUIREMENTS.md) and include only the selected hard dependencies.
3. Read the corresponding records in [work.json](work.json) for exact source paths, deliverables, conditions, acceptance and evidence. Keep the SDD, graph and authority map at the same commit.
4. Obtain separate implementation authority for the selected scope. No planning status authorizes an assignment, deployment, release, credential use or destructive operation.

## Inventory

| Specification | Modules | Molecules | Requirements | Ready | Conditional | Blocked |
| --- | --- | --- | --- | --- | --- | --- |
| [P01 · Application subdomains and access](P01.md) | 3 | 4 | 9 | 4 | 0 | 0 |
| [P02 · Rauthy, household users and application SSO](P02.md) | 4 | 7 | 16 | 9 | 0 | 0 |
| [P03 · Storage, Files & Cloud](P03.md) | 5 | 7 | 17 | 8 | 1 | 0 |
| [P04 · Native backup, restore and migration](P04.md) | 7 | 11 | 19 | 13 | 0 | 0 |
| [P05 · Network profiles and workload egress](P05.md) | 3 | 5 | 10 | 4 | 1 | 0 |
| [P06 · Personal VMs, private sessions and headless services](P06.md) | 4 | 9 | 13 | 6 | 3 | 0 |
| [P07 · Daily services and collaboration](P07.md) | 3 | 10 | 16 | 5 | 5 | 0 |
| [P08 · Desktop and VM console windows](P08.md) | 1 | 1 | 3 | 1 | 0 | 0 |
| [P09 · Management and scoped optimization](P09.md) | 4 | 2 | 13 | 0 | 2 | 0 |
| **Total** | 34 | 56 | 116 | 50 | 12 | 0 |

**62 Work atoms** · 41 direct prerequisites · 22 READY starting points with no hard inputs. Counts describe the plan only.

| Counted unit | REUSE | CONFIGURE | DELTA | BUILD | CONDITIONAL | DEFERRED |
| --- | --- | --- | --- | --- | --- | --- |
| Requirements | 34 | 13 | 40 | 0 | 12 | 17 |
| Atoms | 0 | 13 | 37 | 0 | 12 | 0 |

## Reading and importing the graph

The file is a normalized, versioned JSON projection for import. It carries no workspace binding, project target, live issue status or assignment. An importer maps these records into the selected API after authorization. The containing Git commit pins this revision. Preserve `id` as the external Work key and the content revision on later edits. No task count or uniform decomposition is implied.

| Level or relation | Join and meaning |
| --- | --- |
| L0 → L1 | `root.id` → `capabilities[].parent`. A capability carries its SD revision and reference-only lineage. Earlier PH, R, D, U and PR identifiers never become prerequisites. |
| L2 | `modules[].parent` is the capability. `owner` identifies the state boundary, `sources` are paths relative to the source root, `reuse` specifies native behavior, `provides` gives the interface and consumers, `excludes` sets non-goals. `spec` is relative to this directory. |
| L3 | `molecules[].parent` is the module. Its title and `done` define a result. Inherit authority, SDD, reuse and exclusions. Its constituent atoms supply changes, output, evidence and prerequisite edges. For a selected branch take the union of inputs outside that branch. |
| L4 | `atoms[].parent` is the molecule. `title` is the objective. Apply `change` only within the linked specification. Inherit the owning module's fields and common contracts. `deliverable`, `accept` and `evidence` are independent obligations. All start PLANNED. |
| Trace | `requirements[].work` contains the matching atom IDs and is the inverse trace for each atom. Keep every applicable `sd`, `need`, `basis` and `module` on import, including cross-capability consumers. REUSE and DEFERRED have no new task. |
| Dependency | Each `depends` entry names a required provider. Reverse lookup gives direct consumers. Follow all predecessors transitively in dependency order, deduplicate by ID and stop at applicable accepted evidence. `acceptanceChoices` expresses an alternative witness, never an all-input code dependency. Apply each matching `integrationRules` entry when selecting the stated product claim. Its providers constrain enablement and acceptance only, so independent work can still start. |
| Readiness | READY means specified for execution after required inputs and owner authority. Roots have no required provider Work. CONDITIONAL requires its exact `gate` first. BLOCKED is reserved for an otherwise actionable item lacking a necessary prerequisite with no available path. Live evidence can remain outstanding after implementation. |
| Primary disposition | REUSE retains a qualifying component. CONFIGURE uses supported settings or packaging. DELTA modifies an existing boundary. BUILD would require a separately justified missing implementation. CONDITIONAL withholds a specific outcome. DEFERRED has no execution. Parent labels summarize the strongest active change, leaving individual conditions on their own rows. |

**Future import.** Only after an explicit target and account decision, match existing external keys and predecessor lineage in that target before creating anything. Retain the section link, inherited fields, exact source revision and requirement links with each record. Create or update only selected missing or changed records. Resolve parent IDs and then provider edges once. Leave unrelated issues and all historical closure states alone. Never translate PLANNED or READY into accepted, in progress or assigned. The owner-facing index carries private references outside this public-safe tree.
