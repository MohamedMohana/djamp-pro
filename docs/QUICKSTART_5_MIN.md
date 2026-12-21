# DJAMP PRO 5-Minute Quickstart

## 1) Start DJAMP PRO

```bash
npm run dev
```

## 2) Add your project

- Click `Add Project`, then `Choose Folder…`, and pick the folder of your Django, FastAPI, or Flask project
- DJAMP PRO shows what it found and fills in a name and a domain (`<project>.test`)
- Keep HTTPS on and pick the database
- Click `Add Project`

The app module, the Python it runs with, the port, and further domains are under `More options`. You can also change all of them later in the project's tabs.

## 3) Start it

- Click `Start` at the top right
- Click `Open Site`, or the address next to the project's name (usually `https://<project>.test`)

The first start can take a few minutes, because DJAMP PRO installs the project's Python packages. The `Logs` tab shows how far it is, and `Stop` ends it. [Python environments](PYTHON_ENVIRONMENTS.md) explains how it finds out what your project needs.

## 4) Set up once

DJAMP PRO reminds you of these on its first screen. They are optional, and each asks for your password:

- `Settings` → `DJAMP Helper`: opens your sites without a port number and stops repeated password prompts
- `Settings` → `Root Certificate`: lets your browser trust your local `https://` sites

## 5) Troubleshoot quickly

A project that needs attention says so on its page, with the next step. Its output is in the `Logs` tab. To check DJAMP PRO itself:

```bash
curl -s http://127.0.0.1:8765/health
lsof -nP -iTCP:8443 -sTCP:LISTEN
```
