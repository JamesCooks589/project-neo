# AI agents

Project Neo can serve AI agents over the
[Model Context Protocol](https://modelcontextprotocol.io) (MCP). An agent that
has been building your API can write a workflow showing how the endpoints fit
together, and it appears in the app for you to look at, change and run.

## Connect an agent

1. Open **AI agents** in the app and turn on **Let agents connect**.
2. Choose your agent, press the copy button and follow the steps shown:
   - **Claude Code** and **Gemini CLI:** run the copied command in a terminal.
   - **Codex:** paste the copied settings at the end of .codex/config.toml in
     your user folder, or over an earlier project-neo section.
   - **Another agent:** use the JSON with any MCP client that supports HTTP and
     runs on this computer. Some name the settings differently.
3. Keep Project Neo open, and start a new session in your agent.

Websites such as ChatGPT cannot connect, because the server can only be reached
from your own computer.

Then ask for what you want to see, for example:

> You just added the order endpoints. Show me in Project Neo how you expect
> them to be used together.

A notice appears when the agent saves a workflow, with **Show it** to open it.

## What agents can do

| Tool            | Does                                                                    |
| --------------- | ----------------------------------------------------------------------- |
| get_flow_format | Explains how to write a workflow, with an example.                      |
| list_projects   | Lists your projects.                                                    |
| get_project     | Lists a project's workflows, requests and environments.                 |
| get_flow        | Reads one workflow, its requests and any issues.                        |
| check_flow      | Checks a workflow without saving it, and lists any issues.              |
| save_flow       | Adds or changes a workflow and its requests.                            |
| run_flow        | Runs a workflow in an environment you have allowed.                     |
| list_runs       | Lists recent runs and whether you or an agent started each.             |
| get_run         | Shows what each step sent, received and decided, with secrets redacted. |

The tools say flow for workflow, because it is the shorter everyday word. All
but the first two need a project ID from list_projects. If you have several
projects, tell the agent which one to use.

Agents cannot delete anything or change environments. To change a saved
workflow, an agent must have read its latest revision, so it cannot silently
overwrite your edits.

Agents can add a note to a workflow or a step to say why it is there. Notes
show on the board, and you can edit them like anything else.

## Let agents run workflows

Agents can't run anything until you tick an environment under **Let agents run
workflows in** your project. Each environment of each project is allowed
separately, so an agent can run against your local API while anything live
stays off. get_project tells the agent where it may run. Deleting an
environment or project ends its permission. A run is also refused, with nothing
sent, when the environment lacks a secret or value the workflow needs.

Runs an agent started say **by an agent** in the history.

## Keeping it safe

- Access is off until you turn it on, and the server only listens on your own
  computer while the app is open.
- Each request needs a key, which the copied details contain. It has no expiry
  date, so agents stay connected when you restart the app. **Replace key** shuts
  out every agent until you connect it again; use it if anyone else may have
  seen the key.
- Agents that connect can read and change workflows and requests in every
  project, not only the one on screen.
- Agents see the names of secrets and environment values, never what they are
  set to. They can read anything typed into a request as plain text, so keep
  tokens and passwords in secrets.
- Run history includes what your API sent back, which agents can read.
- Running a workflow sends real requests with the environment's secrets. An
  agent that may run workflows in an environment could send its secrets to any
  address, so allow only environments you could afford that for. When you press Run
  yourself on a workflow an agent wrote, check where its requests go first.

## If it does not connect

- The app has to be open with access turned on.
- If port 4320 is taken, the AI agents screen says so. Close the other
  program, or change port in agents.json in the app's user data folder while
  the app is closed, and then copy the connection details again.
- Gemini CLI turns connections off in folders it has not been told to trust.
- A 401 error means the key has changed. Copy the details again.
- If an agent asks for a tool that does not exist, such as get_workspace, it
  has an old list of tools. Start a new session in the agent.
