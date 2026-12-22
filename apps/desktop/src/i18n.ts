import { createContext, useContext } from 'react';
import type { ProjectEnvironment } from './types';

export type Locale = 'en' | 'ar';

type Direction = 'ltr' | 'rtl';

const STORAGE_KEY = 'djamp.locale';

/** Keeps a name of unknown direction from reordering the sentence around it. */
const iso = (value: string) => `\u2068${value}\u2069`;

/** Keeps paths, ports and web addresses left-to-right inside Arabic text. */
const ltr = (value: string | number) => `\u200E${value}\u200E`;

/** Puts names in a row inside a sentence, with `and` before the last one. */
const listOf = (names: string[], comma: string, and: string) =>
  names.length < 2 ? names.join('') : names.slice(0, -1).join(comma) + and + names[names.length - 1];

const arabicPlural = new Intl.PluralRules('ar');

/** A size on the disk, given in megabytes. */
const englishSize = (value: number) =>
  value < 1_000 ? `${value}\u00A0MB` : `${(value / 1_000).toFixed(1)}\u00A0GB`;
const arabicSize = (value: number) =>
  value < 1_000 ? `${value}\u00A0ميغابايت` : `${(value / 1_000).toFixed(1)}\u00A0غيغابايت`;

type EnvironmentSummary = Pick<ProjectEnvironment, 'python' | 'packages' | 'source'>;

/** Puts into words where the controller found out which packages a project needs. */
function describeSource(
  source: string,
  words: { code: string; conda: (name: string) => string; folder: (name: string) => string; file: (name: string) => string },
): string {
  // Without a source there was no list either, so the code decided.
  if (!source || source === 'code') {
    return words.code;
  }
  const [, conda] = /^conda environment (.+)$/.exec(source) ?? [];
  const [, folder] = /^(.+) folder$/.exec(source) ?? [];
  return conda ? words.conda(conda) : folder ? words.folder(folder) : words.file(source);
}

const enMessages = {
  common: {
    cancel: 'Cancel',
    continue: 'Continue',
    dismiss: 'Dismiss',
    copy: 'Copy',
    copied: 'Copied',
    revert: 'Revert',
    tryAgain: 'Try Again',
    technicalDetails: 'Technical details',
    notSet: 'Not set',
    startFirst: 'Start the project to use these.',
    waitForAnswer: 'You can use these once the project answers.',
    unknownError: 'No further details are available.',
    themes: {
      system: 'System',
      light: 'Light',
      dark: 'Dark',
    },
    status: {
      stopped: 'Stopped',
      starting: 'Starting…',
      running: 'Running',
      stopping: 'Stopping…',
      error: 'Needs attention',
    },
    databaseTypes: {
      postgres: 'PostgreSQL',
      mysql: 'MySQL',
      redis: 'Redis',
      none: 'None',
    },
    frameworks: {
      django: 'Django',
      fastapi: 'FastAPI',
      flask: 'Flask',
      asgi: 'ASGI (uvicorn)',
      wsgi: 'WSGI (uvicorn)',
    },
  },
  toolbar: {
    label: 'Toolbar',
    addProject: 'Add Project',
    openSite: 'Open Site',
    folder: 'Folder',
    editor: 'Editor',
    terminal: 'Terminal',
    restart: 'Restart',
    start: 'Start',
    stop: 'Stop',
    settings: 'Settings',
    startName: (name: string) => `Start ${iso(name)}`,
    stopName: (name: string) => `Stop ${iso(name)}`,
    hints: {
      openSite: 'Open this project’s site in your browser',
      folder: 'Open the project folder',
      editor: 'Open the project in Visual Studio Code',
      terminal: 'Open Terminal in the project folder',
      selectFirst: 'Select a project first',
      startFirst: 'Start the project first',
    },
  },
  sidebar: {
    label: 'Projects and services',
    search: 'Search projects',
    projects: 'Projects',
    projectCount: (count: number) => `${count} ${count === 1 ? 'project' : 'projects'}`,
    services: 'Services',
    loading: 'Loading projects…',
    empty: 'No projects yet',
    unavailable: 'Your projects appear here once DJAMP PRO has started.',
    noMatches: 'No project matches your search.',
    unsaved: 'Unsaved changes',
    deleteProject: 'Delete the selected project',
    refresh: 'Refresh List',
    switchLanguage: 'العربية',
    switchLanguageHint: 'Switch to Arabic',
  },
  services: {
    proxy: 'Web Proxy',
    helper: 'DJAMP Helper',
    rootCa: 'Root Certificate',
    unavailable: 'Unknown',
    proxyStates: {
      unknown: 'Checking…',
      running: 'On',
      idle: 'Idle',
      down: 'Off',
    },
    helperStates: {
      unknown: 'Checking…',
      running: 'On',
      stopped: 'Not running',
      missing: 'Not installed',
    },
    rootCaStates: {
      unknown: 'Checking…',
      trusted: 'Trusted',
      untrusted: 'Not trusted',
    },
  },
  databases: {
    title: 'Databases',
    subtitle:
      'DJAMP PRO runs them on this Mac for all your projects. Each has its own port and data, apart from any database you already use.',
    startAll: 'Start All',
    stopAll: 'Stop All',
    installed: 'Installed',
    notInstalled: 'Not installed',
    loading: 'Loading databases…',
    loadFailed: 'The databases couldn’t be read',
    summary: {
      unknown: 'Checking…',
      off: 'Off',
      installing: 'Installing…',
      starting: 'Starting…',
      attention: 'Needs attention',
      on: (count: number) => `${count} on`,
    },
    states: {
      not_installed: 'Not installed',
      installing: 'Installing…',
    },
    kinds: {
      database: 'Database',
      cache: 'Cache and queues',
      vector: 'Vectors for AI',
      search: 'Full-text search',
    },
    about: {
      postgres:
        'The usual choice for Django projects. It comes with pgvector, which stores and searches the vectors of AI projects.',
      mysql: 'The database behind many websites and shared hosts.',
      redis: 'Keeps data in memory. Django uses it as a cache, and Celery for its task queues.',
      qdrant:
        'For AI projects: it finds the texts or images that are closest in meaning. Its dashboard opens in your browser.',
      chroma: 'A small database for AI projects, such as a chatbot that answers from your own documents.',
      opensearch:
        'Searches through large amounts of text, much like Elasticsearch. It uses about 1 GB of memory while it runs.',
    },
    version: (version: string) => `Version ${version}`,
    port: (port: number) => `Port ${port}`,
    openConsole: 'Open Dashboard',
    tabsLabel: 'Database settings',
    tabs: {
      general: 'General',
      log: 'Log',
    },
    logEmpty: 'Nothing here yet. Log lines appear when it starts.',
    install: (name: string) => `Install ${iso(name)}`,
    installSize: (download: number, disk: number) =>
      `Homebrew downloads about ${englishSize(download)}. Installed, it takes about ${englishSize(disk)} on this Mac.`,
    installOwnRecipe: (name: string) =>
      `Homebrew doesn’t know ${iso(name)} by itself. DJAMP PRO adds a small recipe to your Homebrew, which gets ${iso(name)} from its official page on GitHub and checks the file.`,
    installCommand: 'This command does the same in Terminal:',
    steps: {
      waiting: 'Waiting for the other installation…',
      preparing: 'Getting ready…',
      downloading: 'Downloading…',
      installing: 'Installing…',
      cancelling: 'Cancelling…',
    },
    downloaded: (done: number, total: number) => `${done} of about ${englishSize(total)}`,
    installOutput: 'What Homebrew says',
    installOutputEmpty: 'Nothing here yet.',
    homebrewTitle: 'Homebrew isn’t installed',
    homebrewText:
      'DJAMP PRO installs databases with Homebrew, which many developers use to install programs on the Mac. Get it first, then come back here.',
    getHomebrew: 'Get Homebrew',
    connectTitle: 'Connect',
    address: 'Address',
    host: 'Host',
    portLabel: 'Port',
    user: 'User',
    password: 'Password',
    noPassword: 'None. Only programs on this Mac can connect.',
    database: 'Database',
    pythonTitle: 'In Python',
    startOnLaunch: 'Start with DJAMP PRO',
    startOnLaunchHint: 'It starts by itself whenever you open the app. Quitting the app stops all databases.',
    versionLabel: 'Version',
    versionWith: (version: string, extras: string) => `${version} with ${extras}`,
    versionGone: (version: string) => `${version} (no longer installed)`,
    versionHint: 'Each version has its own databases.',
    versionLocked: (name: string) => `Each version has its own databases. Stop ${iso(name)} to choose another one.`,
    dataFolder: 'Data folder',
    dataFolderHint: 'It is created at the first start.',
    openFolderFailed: 'The data folder didn’t open',
    extras: 'Extras',
    extrasList: (names: string[]) => names.join(', '),
    features: {
      pgvector: 'pgvector',
      search: 'Search',
      json: 'JSON',
      timeseries: 'Time series',
      bloom: 'Bloom filters',
      knn: 'Vector search',
    },
    noPgvector: 'This version has no pgvector, which AI projects use to store vectors.',
    pgvectorElsewhere: (version: string) => `Version ${version} has it.`,
    postgresWithPgvector: (version: string) => `PostgreSQL ${version} with pgvector`,
    addedNextTo: 'It is added next to your version, which keeps its databases.',
    noKnn: 'Homebrew’s OpenSearch has no vector search. For vectors, use PostgreSQL, Redis, Qdrant or Chroma.',
    viewLog: 'View Log',
    seeWhy: 'Open Databases to see why.',
    installedToast: (name: string) => `${iso(name)} is installed`,
    chooseVersion: (version: string) => `Choose version ${version} to use it. It starts without databases.`,
    requestFailed: 'That didn’t work',
    problems: {
      somebody: 'Another program',
      process: (name: string, pid: number) => `${name} (process ${pid})`,
      portText: (name: string, port: number, owner: string) =>
        `${iso(owner)} already uses port ${port}, so ${iso(name)} can’t start. Quit that program, then try again.`,
      brokenTitle: (name: string) => `${iso(name)} is installed, but it doesn’t run`,
      brokenText: 'The details say why.',
      brokenRepair: 'Installing it again usually helps. Run this command in Terminal, then try again:',
      dataVersionTitle: (name: string) => `${iso(name)} is no longer installed`,
      dataVersionText: (name: string) =>
        `Your databases were created with ${iso(name)}. Install that version again to use them.`,
      dataVersionOther: 'Or choose another version below. It starts without databases, and the old ones stay where they are.',
      dataUnknownTitle: (name: string) => `The data of ${iso(name)} can’t be opened`,
      dataUnknownText: 'The data folder doesn’t say which version created it, so DJAMP PRO leaves it as it is.',
      folderTitle: 'The data folder isn’t empty',
      folderText: (name: string) =>
        `It holds files that don’t belong to ${iso(name)}. Move them somewhere else, then try again.`,
      createTitle: (name: string) => `${iso(name)} couldn’t create its data folder`,
      startText: 'It ended while it was starting. The details say why.',
      slowStartTitle: (name: string) => `${iso(name)} needs longer than usual`,
      slowStartText: 'It is still starting. After a crash it checks its data first, which can take minutes.',
      stoppedTitle: (name: string) => `${iso(name)} stopped unexpectedly`,
      stoppedText: 'The details show the last lines of its log.',
      slowStopTitle: (name: string) => `${iso(name)} is still shutting down`,
      slowStopText: 'It may need a while to save its data. The log shows what it is doing.',
      diskTitle: 'There isn’t enough space on this Mac',
      diskText: (name: string, needed: number, free: number) =>
        `${iso(name)} needs about ${englishSize(needed)}, but only ${englishSize(free)} are free. Free up some space, then try again.`,
      installTitle: (name: string) => `${iso(name)} wasn’t installed`,
      installText: 'Homebrew stopped with an error. The details say why.',
      otherTitle: (name: string) => `Something went wrong with ${iso(name)}`,
    },
  },
  startup: {
    title: 'Starting DJAMP PRO…',
    normal: 'Getting its background service ready. This usually takes a few seconds.',
    slow: 'The first launch after installing takes a little longer.',
    verySlow: 'Still starting. DJAMP PRO waits up to 30 seconds.',
    failedTitle: 'DJAMP PRO couldn’t start',
    reasons: {
      missing: {
        cause: 'A part of the app is missing: the background service that runs your projects.',
        next: 'Download DJAMP PRO again and replace the copy in your Applications folder.',
      },
      blocked: {
        cause: 'The background service that runs your projects couldn’t be opened.',
        next: 'Quit DJAMP PRO and open it again. If that doesn’t help, download it again and replace the copy in your Applications folder.',
      },
      ended: {
        cause: 'The background service that runs your projects started and ended right away.',
        next: 'Try again. If it keeps happening, quit other programs that use port 8765, then open DJAMP PRO again.',
      },
      slow: {
        cause: 'The background service that runs your projects didn’t answer within 30 seconds.',
        next: 'Try again. The first launch after installing can take longer on a busy Mac.',
      },
      other: {
        cause: 'The background service that runs your projects isn’t answering.',
        next: 'Try again. If that doesn’t help, quit DJAMP PRO and open it again.',
      },
    },
    guide: 'Troubleshooting Guide',
    lostTitle: 'DJAMP PRO lost contact with its background service.',
    lostNext: 'It is reconnecting by itself. The list below shows the last known state.',
    tryNow: 'Try Now',
  },
  welcome: {
    title: 'Welcome to DJAMP PRO',
    text: 'Run your Django, FastAPI and Flask projects on this Mac, each at an address of its own, such as https://my-project.test.',
    addFirst: 'Add Your First Project',
    setupTitle: 'Worth setting up once',
    helperTitle: 'DJAMP Helper',
    helperText: 'Opens your sites without a port number and stops the repeated password prompts.',
    rootCaTitle: 'Root Certificate',
    rootCaText: 'Lets your browser trust your local https:// sites.',
    setUp: 'Set Up',
    done: 'Done',
  },
  project: {
    tabsLabel: 'Project settings',
    tabs: {
      general: 'General',
      domain: 'Domain & HTTPS',
      python: 'Python',
      database: 'Database',
      environment: 'Environment',
      logs: 'Logs',
    },
    openAddress: 'Open in your browser',
    copyAddress: 'Copy address',
    startToOpen: 'Start the project to open it.',
    firstStart: 'The first start can take a few minutes while DJAMP PRO installs the project’s Python packages.',
    firstStartNext: 'The log shows how far it is. Press Stop to end it.',
    manualOpen: (url: string) => `Your browser didn’t open. Open this address yourself: ${url}`,
    openFolderFailed: 'The project folder didn’t open',
    openEditorFailed: 'Visual Studio Code didn’t open',
    openTerminalFailed: 'Terminal didn’t open',
  },
  general: {
    name: 'Name',
    folder: 'Folder',
    copyPath: 'Copy path',
    openFolder: 'Open folder',
    framework: 'Framework',
    tasksTitle: 'Tasks',
    migrate: 'Migrate',
    migrateDjango: 'Update the database to match your models.',
    migrateOther: 'Run the Alembic or Flask-Migrate upgrades.',
    collectstatic: 'Collectstatic',
    collectstaticText: 'Gather the static files into one folder.',
    dbShell: 'Database Shell',
    dbShellText: 'Work on the database in Terminal.',
    dbAdmin: 'Database Admin',
    dbAdminText: 'Browse the tables in your browser.',
    migrateDone: 'Migrations are up to date',
    migrateFailed: 'Migrate didn’t finish',
    collectstaticDone: 'Static files collected',
    collectstaticFailed: 'Collectstatic didn’t finish',
    dbShellFailed: 'The database shell didn’t open',
    dbShellFailedNext: 'Check that psql or mysql is installed and that this project has a database.',
    dbAdminFailed: 'The database admin page didn’t open',
    dbAdminManual: 'Your browser didn’t open. Open this address yourself:',
    deleteTitle: 'Delete this project',
    deleteText: 'Removes it from DJAMP PRO. The files in the project folder stay as they are.',
    deleteButton: 'Delete Project…',
  },
  domain: {
    domain: 'Domain',
    domainHint: 'Names that end in .test never clash with real websites.',
    aliases: 'Other domains',
    aliasesHint: 'Separate several with commas.',
    aliasesPlaceholder: 'api.my-project.test, admin.my-project.test',
    https: 'HTTPS',
    httpsHint: 'Open this site with https://',
    certificate: 'Certificate',
    certificateTrusted: 'This Mac trusts it.',
    certificateUntrusted: 'This Mac doesn’t trust it yet, so browsers show a warning.',
    certificateSetUp: 'Set Up Root Certificate',
    opensAt: 'Opens at',
    portNeeded: (port: number) => `The address needs :${port} until the DJAMP Helper is running.`,
    portNeededStandardOff: (port: number) =>
      `The address needs :${port} because the standard ports are not in use.`,
    setUpHelper: 'Set Up Helper',
    proxySettings: 'Web Proxy Settings',
    mode: 'Domain mode',
    modes: {
      local_only: 'Local domains only (.test recommended)',
      public_override: 'Public-domain override (advanced, risky)',
    },
    publicDetected:
      'This is a real internet domain. When you save, DJAMP PRO turns on public-domain overrides for you.',
    publicWarning:
      'While the override is in place, this Mac opens your project instead of the real website. Some browsers may refuse to open it.',
  },
  python: {
    settingsModule: 'Settings module',
    settingsModuleHint: 'The Django settings this project runs with, such as config.settings.',
    appModule: 'App module',
    appModuleHint: 'Where your app object is, written as module:variable, such as main:app.',
    runsWith: 'Runs with',
    runtimes: {
      uv: 'uv (recommended)',
      conda: 'Conda environment',
      system: 'System Python',
      custom: 'Custom interpreter',
    },
    runtimeHints: {
      uv: 'DJAMP PRO creates an environment for the project and installs its packages there.',
      conda: 'The environment must already contain the project’s packages.',
      system: 'Uses the python3 of this Mac, with the packages that are installed there.',
      custom: 'The Python you choose must already have the project’s packages.',
    },
    switchTitle: 'This project can use uv instead of Conda',
    switchText: (env: string) =>
      [
        'DJAMP PRO finds out which packages the project needs and installs them in an environment just for it.',
        env && `If the project has no list of its packages, the versions come from the Conda environment ${iso(env)}.`,
        'Your Conda environments stay as they are, and you can switch back here at any time.',
      ]
        .filter(Boolean)
        .join(' '),
    switch: 'Switch to uv',
    switchAndRestart: 'Switch to uv and Restart',
    switchAndStart: 'Switch to uv and Start',
    switched: (name: string) => `${iso(name)} switched to uv`,
    switchedNext: 'The next start creates its environment, which can take a few minutes.',
    environmentFolder: 'Environment folder',
    version: 'Python version',
    condaEnv: 'Conda environment',
    interpreter: 'Interpreter',
    debug: 'Debug mode',
    debugHint: 'Show detailed error pages while you develop.',
    port: 'Internal port',
    portHint: 'The project answers here, and the web proxy forwards its address to it.',
  },
  database: {
    type: 'Type',
    server: 'Server',
    name: 'Database',
    user: 'User',
    actions: 'Open with',
    adminPostgresOnly: 'DB Admin works with PostgreSQL projects only.',
    source: 'DJAMP PRO reads the database name, user and password from the project’s .env file.',
    namedServer: 'The project’s .env file names this server, so it starts together with the project.',
    otherServer: (name: string, own: string) =>
      `The project’s .env file names this server, so DJAMP PRO leaves it alone. To use the ${name} that DJAMP PRO runs, which has its own data, change the address there to ${own}.`,
    redisHint: 'For a cache or for Celery. It starts with the project.',
    redisAddress: 'The project can read this address from REDIS_URL.',
    noneTitle: 'No managed database',
    noneText: 'This project uses SQLite or a database that you run yourself.',
  },
  environment: {
    intro: 'Read from the project’s .env file. Passwords and keys are hidden.',
    editHint: 'To change a value, edit the .env file.',
    emptyTitle: 'No environment variables',
    emptyText: 'The project has no .env file, or the file is empty.',
    name: 'Name',
    value: 'Value',
  },
  logs: {
    sourceLabel: 'Log',
    sources: {
      django: 'App',
      proxy: 'Proxy',
      database: 'Database',
    },
    live: 'Updates by itself',
    paused: 'Not updating',
    copy: 'Copy Log',
    jump: 'Jump to Latest',
    empty: 'Nothing here yet. Log lines appear when the project starts.',
    emptyProxy: 'Nothing here yet. Log lines appear when the web proxy handles a request.',
    emptyDatabase: 'Nothing here yet. Log lines appear when the project’s database starts.',
    failed: 'The log couldn’t be read.',
  },
  form: {
    unsaved: 'You have unsaved changes.',
    restartNote: (name: string) => `${iso(name)} restarts to use them.`,
    save: 'Save',
    saveAndRestart: 'Save and Restart',
    notSavedYet: 'Not saved yet, because something else is under way. Save again when it is done.',
    saved: 'Changes saved',
    saveFailed: 'The changes weren’t saved',
    fixFirst: 'Check the marked fields first.',
    nameRequired: 'Give the project a name.',
    domainRequired: 'Enter a domain, such as my-project.test.',
    domainInvalid: 'Use letters, numbers, hyphens and dots only.',
    domainTaken: (name: string) => `${iso(name)} already uses this domain.`,
    moduleRequired: 'Enter the app module, such as main:app.',
    portInvalid: 'Enter a number from 1024 to 65535.',
    portReserved: 'DJAMP PRO uses this port itself. Choose another one.',
    portShared: (name: string) => `${iso(name)} uses this port too. Only one of them can run at a time.`,
    portTaken: (name: string, port: string) =>
      `Another program already uses port ${port}, so ${iso(name)} still runs as before. Choose another port, or quit that program and save again.`,
    condaRequired: 'Enter the name of the Conda environment.',
    interpreterRequired: 'Enter the path of the Python interpreter.',
  },
  notices: {
    startTitle: (name: string) => `${iso(name)} didn’t start`,
    startCauses: {
      other: 'It ended before it began to answer. The last log lines usually say why.',
      uv: 'DJAMP PRO runs this project with uv, but uv isn’t installed or can’t be found. Install uv, then try again.',
      offline: 'The project’s Python packages couldn’t be downloaded. Check your internet connection, then try again.',
      environment: 'DJAMP PRO couldn’t install the Python packages this project needs. The details say why.',
      conda: 'DJAMP PRO couldn’t use the Conda environment of this project. Check that Conda is installed and that the environment exists.',
      interpreter: 'DJAMP PRO couldn’t use the Python interpreter chosen for this project. Check that it still exists, or choose another.',
      managePy: 'The project folder no longer contains manage.py. If you moved the project, delete it here and add it again from its new folder.',
      databaseMissing: (name: string) =>
        `This project needs ${name}, which isn’t installed yet. You can install it under Databases.`,
      databaseFailed: (name: string) =>
        `This project needs ${name}, but DJAMP PRO couldn’t start it. The details say why.`,
      databaseNotReady: (name: string) =>
        `${name} is running, but DJAMP PRO couldn’t prepare this project’s database there. The details say why.`,
      serverSilent: (name: string, address: string, own: string) =>
        `The project’s .env file names a ${name} server at ${address}, which doesn’t answer. Start that server, or change the address there to ${own} to use the one that DJAMP PRO runs.`,
      appModule: 'The app module isn’t written correctly. It should look like main:app.',
      package: (name: string) => `The Python package ${iso(name)} is missing. Add it to the project’s requirements, then try again.`,
      packageElsewhere: (name: string) =>
        `The Python package ${iso(name)} is missing. Install it in the environment this project runs with, then try again.`,
      port: 'Another program took the project’s port. Quit that program, or give the project another port.',
      noAnswer: 'The background service stopped answering. Try again.',
      domain: 'The project’s domain isn’t allowed as it is. Check the Domain & HTTPS tab.',
    },
    switchInstead: 'Or switch to uv, and DJAMP PRO installs what the project needs.',
    installUv: 'How to Install uv',
    openDatabases: 'Open Databases',
    viewEnvironment: 'View Environment',
    changeModule: 'Change App Module',
    changePython: 'Change Python',
    changeDomain: 'Change Domain',
    portTitle: (port: number) => `Port ${port} is taken`,
    portText: (name: string, port: number) =>
      `Another program already answers on port ${port}, so ${iso(name)} can’t start. Quit that program, or give the project another port.`,
    changePort: 'Change Port',
    stopTitle: (name: string) => `${iso(name)} didn’t stop`,
    stopText: 'Try again. If it keeps running, quit DJAMP PRO and open it again.',
    crashedTitle: (name: string) => `${iso(name)} isn’t answering`,
    crashedText: (port: number) =>
      `The project is running, but nothing answers on port ${port}. The logs usually say why.`,
    viewLogs: 'View Logs',
    proxyTitle: 'The web proxy isn’t running',
    proxyText: (address: string) => `The project runs, but ${address} won’t open until the proxy is back.`,
    startProxy: 'Start Proxy',
    standardPortsTitle: 'Ports 80 and 443 aren’t available',
    standardPortsText: (address: string) =>
      `Another program probably uses them, so this project opens at ${address} for now. Quit that program, then try again.`,
    hostsTitle: (domain: string) => `This Mac can’t find ${domain} yet`,
    hostsText: 'DJAMP PRO couldn’t add the domain to the hosts file, so the site may not open.',
    certificateTitle: 'Your browser will warn about this site',
    certificateText: 'The DJAMP PRO root certificate isn’t trusted on this Mac yet.',
    noCertificateTitle: (domain: string) => `There is no certificate for ${domain}`,
    noCertificateText: 'DJAMP PRO couldn’t create it, so https:// may not work. Restart the project to try again.',
    modulesTitle: 'DJAMP PRO didn’t install everything the project imports',
    modulesText: (names: string[], file: string) =>
      `It doesn’t know which packages these modules come from: ${names.join(', ')}. If the project needs them, add their packages to ${file}, then restart it.`,
    modulesUv: (names: string[], file: string) =>
      `It doesn’t know which packages these modules come from: ${names.join(', ')}. If the project needs them, add their packages with the command uv add in the folder of ${file}, then restart the project. Editing that file alone isn’t enough.`,
    addedTitle: 'DJAMP PRO installed packages that the project doesn’t list',
    addedText: (names: string[], file: string) =>
      `The app also needs ${listOf(names, ', ', ' and ')}, but ${file} doesn’t say so. Add ${names.length === 1 ? 'it' : 'them'} there, so that the project also runs on other computers.`,
    addedUv: (names: string[], file: string) =>
      `The app also needs ${listOf(names, ', ', ' and ')}, but ${file} doesn’t say so. Add ${names.length === 1 ? 'it' : 'them'} with the command uv add in the folder of that file, so that the project also runs on other computers.`,
    addedNoList: (names: string[], file: string) =>
      `The project has no list of its packages, so DJAMP PRO installed what its code uses: ${names.join(', ')}. Write them into ${file}, so that the project also runs on other computers.`,
    copyNames: 'Copy Names',
    openEditor: 'Open in Editor',
    openTerminal: 'Open Terminal',
    setUp: 'Set Up',
    sharedPortTitle: (name: string) => `${iso(name)} uses the same port`,
    sharedPortText: (port: number) => `Both projects use port ${port}, so only one of them can run at a time.`,
  },
  add: {
    title: 'Add Project',
    folderTitle: 'Which folder is your project in?',
    folderText: 'Choose the folder that contains manage.py, or the file that creates your FastAPI or Flask app.',
    chooseFolder: 'Choose Folder…',
    pickerTitle: 'Choose a project folder',
    typePath: 'Or type its path',
    detecting: 'Looking at your project…',
    notFoundTitle: 'No Django, FastAPI or Flask project here',
    notFoundText: 'Check that this is the folder with manage.py, or with the file that creates your app.',
    detectionTimedOut: 'This is taking too long. Check that the folder isn’t on a slow drive, then try again.',
    pickerFailed: 'The folder window didn’t open. Type the path instead.',
    found: (framework: string) => `Found a ${framework} project`,
    changeFolder: 'Change Folder',
    databaseTitle: 'Database',
    databases: {
      postgres: 'DJAMP PRO runs it for you.',
      mysql: 'DJAMP PRO runs it for you.',
      none: 'SQLite, or a database you run yourself.',
    },
    databaseNotes: {
      postgres:
        'DJAMP PRO reads the name, user and password from the project’s .env file, and adds a marked block there that points DB_HOST and DB_PORT to this Mac.',
      mysql:
        'DJAMP PRO reads the name, user and password from the project’s .env file, and adds what is missing there in a marked block. If the file names a MySQL server of your own, the project keeps using that one.',
    },
    moreOptions: 'More options',
    submit: 'Add Project',
    submitting: 'Adding…',
    failed: 'The project wasn’t added',
    added: (name: string) => `${iso(name)} added`,
  },
  remove: {
    title: (name: string) => `Delete ${iso(name)}?`,
    text: 'This removes the project from DJAMP PRO. The files in the project folder stay as they are.',
    running: 'It is running now and will be stopped.',
    typeName: (name: string) => `Type ${iso(name)} to confirm`,
    submit: 'Delete Project',
    submitting: 'Deleting…',
    failed: 'The project wasn’t deleted',
  },
  toasts: {
    started: (name: string) => `${iso(name)} is running`,
    environment: ({ python, packages, source }: EnvironmentSummary) => {
      const origin = describeSource(source, {
        code: 'the project’s code',
        conda: (name) => `the Conda environment ${name}`,
        folder: (name) => `the ${name} folder`,
        file: (name) => name,
      });
      return `Python ${python} with ${packages} ${packages === 1 ? 'package' : 'packages'}, based on ${origin}.`;
    },
    stopped: (name: string) => `${iso(name)} stopped`,
    restarted: (name: string) => `${iso(name)} restarted`,
    startFailed: (name: string) => `${iso(name)} didn’t start`,
    stopFailed: (name: string) => `${iso(name)} didn’t stop`,
    startFailedNext: 'Select the project to see why.',
    deleted: (name: string) => `${iso(name)} deleted from DJAMP PRO`,
  },
  settings: {
    title: 'Settings',
    subtitle: 'For DJAMP PRO and all your projects',
    tabsLabel: 'Settings',
    tabs: {
      general: 'General',
      proxy: 'Web Proxy',
      domains: 'Domains',
      helper: 'DJAMP Helper',
      rootCa: 'Root Certificate',
    },
    unavailable: 'These settings are available once DJAMP PRO has started.',
    loadFailed: 'The settings couldn’t be loaded.',
    timedOut: 'It took too long. Try again.',
    saveAndApply: 'Save & Apply',
    saved: 'Settings saved and applied',
    saveFailed: 'The settings weren’t saved',
    applyFailed: 'The settings were saved, but the web proxy didn’t restart',
    appearance: 'Appearance',
    appearanceHint: 'System follows your Mac.',
    language: 'Language',
    status: 'Status',
    proxyIntro:
      'The web proxy connects addresses such as https://my-project.test to your projects. It starts by itself with your first project.',
    proxyStates: {
      unknown: 'Checking…',
      running: 'Running',
      idle: 'Idle. It starts with your first project.',
      down: 'Not running',
    },
    proxyListening: (httpPort: number, httpsPort: number) =>
      `Listens on port ${httpPort} for HTTP and ${httpsPort} for HTTPS.`,
    standardPorts: 'Ports 80 and 443',
    standardActive: 'In use. Your sites open without a port number.',
    standardInactive: 'Not in use. Your sites need a port number.',
    standardIdle: 'Free until your first project starts.',
    enableStandardPorts: 'Enable Standard Ports (80/443)',
    enableStandardPortsHint: 'Lets your sites open without a port number. Needs the DJAMP Helper.',
    httpPort: 'HTTP port',
    httpsPort: 'HTTPS port',
    portInvalid: 'Enter a number from 1 to 65535.',
    portsDiffer: 'Use two different ports.',
    reloadProxy: 'Reload Proxy',
    releasePorts: 'Release 80/443 Now',
    releaseConfirm:
      'DJAMP PRO stops using ports 80 and 443, so your sites need a port number until you reload the proxy.',
    proxyReloaded: 'Web proxy reloaded',
    proxyReloadFailed: 'The web proxy didn’t reload',
    portsReleased: 'Ports 80 and 443 released',
    portsReleaseFailed: 'Ports 80 and 443 weren’t released',
    domainsIntro:
      'DJAMP PRO adds the domains of your projects to the hosts file (/etc/hosts), so this Mac knows where to find them.',
    hostsFile: 'Hosts file',
    syncHosts: 'Sync Hosts Now',
    clearHosts: 'Clear Hosts Overrides',
    clearConfirm:
      'This removes every DJAMP PRO entry from the hosts file (/etc/hosts). Your sites won’t open until you sync the hosts again.',
    hostsSynced: 'Hosts file updated',
    hostsSyncFailed: 'The hosts file wasn’t updated',
    hostsCleared: 'DJAMP PRO entries removed from the hosts file',
    hostsClearFailed: 'The hosts file wasn’t cleared',
    allowPublic: 'Allow Public-Domain Overrides',
    allowPublicHint: 'Risky. While a project uses a real domain, this Mac can’t open the real website.',
    restoreOnQuit: 'Restore System Changes on Quit',
    restoreOnQuitHint: 'When you quit, remove the hosts entries and release ports 80 and 443.',
    helperIntro:
      'A small system service. With it, your sites open without a port number, and DJAMP PRO updates the hosts file without asking for your password each time.',
    helperStates: {
      unknown: 'Checking…',
      running: 'Installed and running',
      stopped: 'Installed, but not running',
      missing: 'Not installed',
    },
    installHelper: 'Install Helper',
    uninstallHelper: 'Uninstall Helper',
    installHelperConfirm:
      'This installs a small system service that updates the hosts file and uses ports 80 and 443. macOS asks for an administrator password once.',
    uninstallHelperConfirm:
      'Ports 80 and 443 are released, so your sites need a port number such as :8443. DJAMP PRO may ask for your password again when it updates the hosts file.',
    helperInstalled: 'DJAMP Helper installed and running',
    helperNotRunningYet: 'The DJAMP Helper is installed but isn’t running yet',
    helperNotRunningNext: 'Choose Install Helper once more.',
    helperInstallFailed: 'The DJAMP Helper wasn’t installed',
    helperInstallFailedNext:
      'Your sites still work, with a port number in their address. The details below say what went wrong.',
    helperUninstalled: 'DJAMP Helper uninstalled',
    helperUninstallFailed: 'The DJAMP Helper wasn’t uninstalled',
    helperPortsFailed: 'The DJAMP Helper is installed, but ports 80 and 443 aren’t in use yet',
    rootCaIntro:
      'DJAMP PRO signs the HTTPS certificates of your local sites itself. Browsers accept them once this Mac trusts the DJAMP PRO root certificate, also called Root CA.',
    rootCaStates: {
      unknown: 'Checking…',
      trusted: 'Trusted on this Mac',
      untrusted: 'Not trusted on this Mac',
    },
    installRootCa: 'Install Root CA',
    uninstallRootCa: 'Uninstall Root CA',
    installRootCaConfirm:
      'This adds the DJAMP PRO root certificate to the trusted certificates in your keychains. macOS asks for an administrator password.',
    uninstallRootCaConfirm:
      'This removes the DJAMP PRO root certificate from your keychains, so browsers warn about your local https:// sites again. macOS may ask for an administrator password.',
    rootCaInstalled: 'Root certificate installed and trusted',
    rootCaInstallFailed: 'The root certificate wasn’t installed',
    rootCaUninstalled: 'Root certificate removed',
    rootCaUninstallFailed: 'The root certificate wasn’t removed',
  },
};

export type Messages = typeof enMessages;

const arMessages: Messages = {
  common: {
    cancel: 'إلغاء',
    continue: 'متابعة',
    dismiss: 'إخفاء',
    copy: 'نسخ',
    copied: 'تم النسخ',
    revert: 'تراجع',
    tryAgain: 'حاول مرة أخرى',
    technicalDetails: 'تفاصيل تقنية',
    notSet: 'غير محدد',
    startFirst: 'شغّل المشروع لتستخدم هذه الأدوات.',
    waitForAnswer: 'تتوفر هذه الأدوات عندما يستجيب المشروع.',
    unknownError: 'لا تتوفر تفاصيل أخرى.',
    themes: {
      system: 'النظام',
      light: 'فاتح',
      dark: 'داكن',
    },
    status: {
      stopped: 'متوقف',
      starting: 'جارٍ التشغيل…',
      running: 'يعمل',
      stopping: 'جارٍ الإيقاف…',
      error: 'يحتاج إلى مراجعة',
    },
    databaseTypes: {
      postgres: 'PostgreSQL',
      mysql: 'MySQL',
      redis: 'Redis',
      none: 'بدون',
    },
    frameworks: {
      django: 'Django',
      fastapi: 'FastAPI',
      flask: 'Flask',
      asgi: 'ASGI (uvicorn)',
      wsgi: 'WSGI (uvicorn)',
    },
  },
  toolbar: {
    label: 'شريط الأدوات',
    addProject: 'إضافة مشروع',
    openSite: 'فتح الموقع',
    folder: 'المجلد',
    editor: 'المحرر',
    terminal: 'الطرفية',
    restart: 'إعادة التشغيل',
    start: 'تشغيل',
    stop: 'إيقاف',
    settings: 'الإعدادات',
    startName: (name: string) => `تشغيل ${iso(name)}`,
    stopName: (name: string) => `إيقاف ${iso(name)}`,
    hints: {
      openSite: 'افتح موقع هذا المشروع في المتصفح',
      folder: 'افتح مجلد المشروع',
      editor: 'افتح المشروع في Visual Studio Code',
      terminal: 'افتح الطرفية في مجلد المشروع',
      selectFirst: 'اختر مشروعًا أولًا',
      startFirst: 'شغّل المشروع أولًا',
    },
  },
  sidebar: {
    label: 'المشاريع والخدمات',
    search: 'ابحث في المشاريع',
    projects: 'المشاريع',
    projectCount: (count: number) => {
      switch (arabicPlural.select(count)) {
        case 'zero':
          return 'لا مشاريع';
        case 'one':
          return 'مشروع واحد';
        case 'two':
          return 'مشروعان';
        case 'few':
          return `${count}\u00A0مشاريع`;
        case 'many':
          return `${count}\u00A0مشروعًا`;
        default:
          return `${count}\u00A0مشروع`;
      }
    },
    services: 'الخدمات',
    loading: 'جارٍ تحميل المشاريع…',
    empty: 'لا توجد مشاريع بعد',
    unavailable: 'تظهر مشاريعك هنا بعد أن يبدأ DJAMP PRO.',
    noMatches: 'لا يوجد مشروع يطابق بحثك.',
    unsaved: 'تغييرات غير محفوظة',
    deleteProject: 'احذف المشروع المحدد',
    refresh: 'تحديث القائمة',
    switchLanguage: 'English',
    switchLanguageHint: 'التبديل إلى الإنجليزية',
  },
  services: {
    proxy: 'الوكيل',
    helper: 'DJAMP Helper',
    rootCa: 'شهادة الجذر',
    unavailable: 'غير معروف',
    proxyStates: {
      unknown: 'جارٍ التحقق…',
      running: 'يعمل',
      idle: 'خامل',
      down: 'متوقف',
    },
    helperStates: {
      unknown: 'جارٍ التحقق…',
      running: 'يعمل',
      stopped: 'لا يعمل',
      missing: 'غير مثبت',
    },
    rootCaStates: {
      unknown: 'جارٍ التحقق…',
      trusted: 'موثوقة',
      untrusted: 'غير موثوقة',
    },
  },
  databases: {
    title: 'قواعد البيانات',
    subtitle:
      'يشغّلها DJAMP PRO على جهازك لجميع مشاريعك. لكل منها منفذ وبيانات خاصة بها، منفصلة عن أي قاعدة بيانات تستخدمها الآن.',
    startAll: 'تشغيل الكل',
    stopAll: 'إيقاف الكل',
    installed: 'المثبتة',
    notInstalled: 'غير المثبتة',
    loading: 'جارٍ تحميل قواعد البيانات…',
    loadFailed: 'تعذّرت قراءة قواعد البيانات',
    summary: {
      unknown: 'جارٍ التحقق…',
      off: 'متوقفة',
      installing: 'جارٍ التثبيت…',
      starting: 'جارٍ التشغيل…',
      attention: 'تحتاج إلى مراجعة',
      on: (count: number) => {
        switch (arabicPlural.select(count)) {
          case 'one':
            return 'واحدة تعمل';
          case 'two':
            return 'اثنتان تعملان';
          default:
            return `${count}\u00A0تعمل`;
        }
      },
    },
    states: {
      not_installed: 'غير مثبت',
      installing: 'جارٍ التثبيت…',
    },
    kinds: {
      database: 'قاعدة بيانات',
      cache: 'ذاكرة مؤقتة وطوابير مهام',
      vector: 'متجهات للذكاء الاصطناعي',
      search: 'بحث في النصوص',
    },
    about: {
      postgres:
        'الخيار المعتاد لمشاريع Django. يأتي معه pgvector الذي يخزّن متجهات مشاريع الذكاء الاصطناعي ويبحث فيها.',
      mysql: 'قاعدة البيانات التي تعتمد عليها مواقع كثيرة واستضافات مشتركة.',
      redis: 'يحفظ البيانات في الذاكرة. يستخدمه Django كذاكرة مؤقتة، ويستخدمه Celery لطوابير المهام.',
      qdrant:
        'لمشاريع الذكاء الاصطناعي: يعثر على النصوص أو الصور الأقرب في المعنى. تُفتح لوحة التحكم الخاصة به في متصفحك.',
      chroma: 'قاعدة بيانات صغيرة لمشاريع الذكاء الاصطناعي، مثل روبوت محادثة يجيب من مستنداتك.',
      opensearch: `يبحث في كميات كبيرة من النصوص، وهو قريب من Elasticsearch. يستخدم نحو 1\u00A0غيغابايت من الذاكرة أثناء عمله.`,
    },
    version: (version: string) => `الإصدار ${ltr(version)}`,
    port: (port: number) => `المنفذ ${port}`,
    openConsole: 'فتح لوحة التحكم',
    tabsLabel: 'إعدادات قاعدة البيانات',
    tabs: {
      general: 'عام',
      log: 'السجل',
    },
    logEmpty: 'لا يوجد شيء هنا بعد. تظهر الأسطر عند التشغيل.',
    install: (name: string) => `تثبيت ${iso(name)}`,
    installSize: (download: number, disk: number) =>
      `حجم التنزيل بواسطة Homebrew نحو ${arabicSize(download)}، ويحتاج بعد التثبيت إلى نحو ${arabicSize(disk)} على جهازك.`,
    installOwnRecipe: (name: string) =>
      `لا يعرف Homebrew برنامج ${iso(name)} من تلقاء نفسه. يضيف DJAMP PRO إلى Homebrew على جهازك وصفة صغيرة تنزّل ${iso(name)} من صفحته الرسمية على GitHub وتتحقق من الملف.`,
    installCommand: 'هذا الأمر يفعل الشيء نفسه في الطرفية:',
    steps: {
      waiting: 'بانتظار انتهاء التثبيت الآخر…',
      preparing: 'جارٍ التحضير…',
      downloading: 'جارٍ التنزيل…',
      installing: 'جارٍ التثبيت…',
      cancelling: 'جارٍ الإلغاء…',
    },
    downloaded: (done: number, total: number) => `${done} من نحو ${arabicSize(total)}`,
    installOutput: 'ما يعرضه Homebrew',
    installOutputEmpty: 'لا يوجد شيء هنا بعد.',
    homebrewTitle: 'Homebrew غير مثبت',
    homebrewText:
      'يثبّت DJAMP PRO قواعد البيانات بواسطة Homebrew، وهو أداة يستخدمها كثير من المطورين لتثبيت البرامج على أجهزة Mac. ثبّته أولًا ثم عد إلى هنا.',
    getHomebrew: 'الحصول على Homebrew',
    connectTitle: 'الاتصال',
    address: 'العنوان',
    host: 'المضيف',
    portLabel: 'المنفذ',
    user: 'المستخدم',
    password: 'كلمة المرور',
    noPassword: 'بدون. لا يمكن الاتصال إلا من البرامج التي تعمل على هذا الجهاز.',
    database: 'قاعدة البيانات',
    pythonTitle: 'في Python',
    startOnLaunch: 'التشغيل مع DJAMP PRO',
    startOnLaunchHint: 'تعمل تلقائيًا كلما فتحت التطبيق. وعند إغلاقه تتوقف جميع قواعد البيانات.',
    versionLabel: 'الإصدار',
    versionWith: (version: string, extras: string) => `${ltr(version)} مع ${ltr(extras)}`,
    versionGone: (version: string) => `${ltr(version)} (لم يعد مثبتًا)`,
    versionHint: 'لكل إصدار قواعد بيانات خاصة به.',
    versionLocked: (name: string) => `لكل إصدار قواعد بيانات خاصة به. أوقف ${iso(name)} لتختار إصدارًا آخر.`,
    dataFolder: 'مجلد البيانات',
    dataFolderHint: 'يُنشأ عند التشغيل الأول.',
    openFolderFailed: 'تعذّر فتح مجلد البيانات',
    extras: 'إضافات',
    extrasList: (names: string[]) => names.map(iso).join('، '),
    features: {
      pgvector: 'pgvector',
      search: 'البحث',
      json: 'JSON',
      timeseries: 'السلاسل الزمنية',
      bloom: 'مرشحات Bloom',
      knn: 'البحث بالمتجهات',
    },
    noPgvector: 'لا يتضمن هذا الإصدار pgvector الذي تخزّن به مشاريع الذكاء الاصطناعي متجهاتها.',
    pgvectorElsewhere: (version: string) => `يتوفر في الإصدار ${ltr(version)}.`,
    postgresWithPgvector: (version: string) => ltr(`PostgreSQL ${version} + pgvector`),
    addedNextTo: 'يُضاف إلى جانب إصدارك الحالي، وتبقى قواعد بياناتك فيه كما هي.',
    noKnn: 'لا تتضمن نسخة Homebrew من OpenSearch البحث بالمتجهات. استخدم للمتجهات PostgreSQL أو Redis أو Qdrant أو Chroma.',
    viewLog: 'عرض السجل',
    seeWhy: 'افتح (قواعد البيانات) لمعرفة السبب.',
    installedToast: (name: string) => `تم تثبيت ${iso(name)}`,
    chooseVersion: (version: string) => `اختر الإصدار ${ltr(version)} لتستخدمه. يبدأ دون قواعد بيانات.`,
    requestFailed: 'تعذّر تنفيذ ذلك',
    problems: {
      somebody: 'برنامج آخر',
      process: (name: string, pid: number) => ltr(`${name} (${pid})`),
      portText: (name: string, port: number, owner: string) =>
        `المنفذ ${port} مستخدم الآن، ويستخدمه ${iso(owner)}، لذلك لا يمكن تشغيل ${iso(name)}. أغلق ذلك البرنامج ثم حاول مرة أخرى.`,
      brokenTitle: (name: string) => `${iso(name)} مثبت، لكنه لا يعمل`,
      brokenText: 'توضّح التفاصيل السبب.',
      brokenRepair: 'تفيد إعادة تثبيته عادةً. نفّذ هذا الأمر في الطرفية ثم حاول مرة أخرى:',
      dataVersionTitle: (name: string) => `لم يعد ${iso(name)} مثبتًا`,
      dataVersionText: (name: string) =>
        `أُنشئت قواعد بياناتك باستخدام ${iso(name)}. ثبّت هذا الإصدار مرة أخرى لتستخدمها.`,
      dataVersionOther: 'أو اختر إصدارًا آخر أدناه. يبدأ دون قواعد بيانات، وتبقى القديمة في مكانها.',
      dataUnknownTitle: (name: string) => `تعذّر فتح بيانات ${iso(name)}`,
      dataUnknownText: 'لا يوضّح مجلد البيانات أي إصدار أنشأه، لذلك يتركه DJAMP PRO كما هو.',
      folderTitle: 'مجلد البيانات ليس فارغًا',
      folderText: (name: string) =>
        `يحتوي على ملفات لا تخص ${iso(name)}. انقلها إلى مكان آخر ثم حاول مرة أخرى.`,
      createTitle: (name: string) => `تعذّر على ${iso(name)} إنشاء مجلد بياناته`,
      startText: 'توقف أثناء التشغيل. توضّح التفاصيل السبب.',
      slowStartTitle: (name: string) => `يحتاج ${iso(name)} إلى وقت أطول من المعتاد`,
      slowStartText: 'ما زال التشغيل جاريًا. بعد أي توقف مفاجئ يفحص بياناته أولًا، وقد يستغرق ذلك دقائق.',
      stoppedTitle: (name: string) => `توقف ${iso(name)} فجأة`,
      stoppedText: 'تعرض التفاصيل آخر أسطر السجل.',
      slowStopTitle: (name: string) => `ما زال إيقاف ${iso(name)} جاريًا`,
      slowStopText: 'قد يحتاج إلى بعض الوقت لحفظ بياناته. يعرض السجل ما يفعله الآن.',
      diskTitle: 'لا توجد مساحة كافية على جهازك',
      diskText: (name: string, needed: number, free: number) =>
        `يحتاج ${iso(name)} إلى نحو ${arabicSize(needed)}، والمتاح ${arabicSize(free)} فقط. وفّر مساحة ثم حاول مرة أخرى.`,
      installTitle: (name: string) => `تعذّر تثبيت ${iso(name)}`,
      installText: 'توقف Homebrew بسبب خطأ. توضّح التفاصيل السبب.',
      otherTitle: (name: string) => `حدثت مشكلة في ${iso(name)}`,
    },
  },
  startup: {
    title: 'جارٍ تشغيل DJAMP PRO…',
    normal: 'نجهّز خدمته التي تعمل في الخلفية. يستغرق هذا بضع ثوانٍ عادةً.',
    slow: 'يستغرق التشغيل الأول بعد التثبيت وقتًا أطول قليلًا.',
    verySlow: `ما زال التشغيل جاريًا. ينتظر DJAMP PRO حتى 30\u00A0ثانية.`,
    failedTitle: 'تعذّر تشغيل DJAMP PRO',
    reasons: {
      missing: {
        cause: 'جزء من التطبيق مفقود، وهو خدمة الخلفية التي تشغّل مشاريعك.',
        next: 'نزّل DJAMP PRO مرة أخرى واستبدل النسخة الموجودة في مجلد التطبيقات.',
      },
      blocked: {
        cause: 'تعذّر فتح خدمة الخلفية التي تشغّل مشاريعك.',
        next: 'أغلق DJAMP PRO وافتحه مرة أخرى. إن لم ينجح ذلك، فنزّله مرة أخرى واستبدل النسخة الموجودة في مجلد التطبيقات.',
      },
      ended: {
        cause: 'بدأت خدمة الخلفية التي تشغّل مشاريعك ثم توقفت فورًا.',
        next: 'حاول مرة أخرى. إن تكرر ذلك، فأغلق البرامج الأخرى التي تستخدم المنفذ 8765 ثم افتح DJAMP PRO من جديد.',
      },
      slow: {
        cause: `لم تستجب خدمة الخلفية التي تشغّل مشاريعك خلال 30\u00A0ثانية.`,
        next: 'حاول مرة أخرى. قد يستغرق التشغيل الأول بعد التثبيت وقتًا أطول إذا كان جهازك مشغولًا.',
      },
      other: {
        cause: 'لا تستجيب خدمة الخلفية التي تشغّل مشاريعك.',
        next: 'حاول مرة أخرى. إن لم ينجح ذلك، فأغلق DJAMP PRO وافتحه من جديد.',
      },
    },
    guide: 'دليل حل المشكلات',
    lostTitle: 'فقد DJAMP PRO الاتصال بخدمة الخلفية.',
    lostNext: 'يعيد الاتصال تلقائيًا. تعرض القائمة أدناه آخر حالة معروفة.',
    tryNow: 'حاول الآن',
  },
  welcome: {
    title: 'مرحبًا بك في DJAMP PRO',
    text: `شغّل مشاريع Django وFastAPI وFlask على جهازك، ولكل مشروع عنوان خاص به، مثل ${ltr('https://my-project.test')}.`,
    addFirst: 'أضف مشروعك الأول',
    setupTitle: 'إعدادات تستحق أن تجهّزها مرة واحدة',
    helperTitle: 'DJAMP Helper',
    helperText: 'يفتح مواقعك دون رقم منفذ، ويوقف طلب كلمة المرور المتكرر.',
    rootCaTitle: 'شهادة الجذر',
    rootCaText: `تجعل متصفحك يثق بمواقعك المحلية التي تبدأ بـ\u00A0${ltr('https://')}.`,
    setUp: 'إعداد',
    done: 'جاهز',
  },
  project: {
    tabsLabel: 'إعدادات المشروع',
    tabs: {
      general: 'عام',
      domain: 'النطاق وHTTPS',
      python: 'Python',
      database: 'قاعدة البيانات',
      environment: 'متغيرات البيئة',
      logs: 'السجلات',
    },
    openAddress: 'افتح في المتصفح',
    copyAddress: 'انسخ العنوان',
    startToOpen: 'شغّل المشروع لتفتحه.',
    firstStart: 'قد يستغرق التشغيل الأول بضع دقائق حتى يثبّت DJAMP PRO حزم Python الخاصة بالمشروع.',
    firstStartNext: 'يعرض السجل ما وصل إليه التشغيل. اضغط (إيقاف) لإنهائه.',
    manualOpen: (url: string) => `تعذّر فتح المتصفح. افتح هذا العنوان بنفسك: ${ltr(url)}`,
    openFolderFailed: 'تعذّر فتح مجلد المشروع',
    openEditorFailed: 'تعذّر فتح Visual Studio Code',
    openTerminalFailed: 'تعذّر فتح الطرفية',
  },
  general: {
    name: 'الاسم',
    folder: 'المجلد',
    copyPath: 'انسخ المسار',
    openFolder: 'افتح المجلد',
    framework: 'إطار العمل',
    tasksTitle: 'المهام',
    migrate: 'الترحيل (Migrate)',
    migrateDjango: 'حدّث قاعدة البيانات لتطابق نماذجك.',
    migrateOther: 'نفّذ ترقيات Alembic أو Flask-Migrate.',
    collectstatic: 'جمع الملفات (Collectstatic)',
    collectstaticText: 'اجمع الملفات الثابتة في مجلد واحد.',
    dbShell: 'طرفية قاعدة البيانات',
    dbShellText: 'اعمل على قاعدة البيانات من الطرفية.',
    dbAdmin: 'إدارة قاعدة البيانات',
    dbAdminText: 'تصفّح الجداول في متصفحك.',
    migrateDone: 'اكتمل الترحيل وقاعدة البيانات محدّثة',
    migrateFailed: 'لم يكتمل الترحيل',
    collectstaticDone: 'تم جمع الملفات الثابتة',
    collectstaticFailed: 'لم يكتمل جمع الملفات الثابتة',
    dbShellFailed: 'تعذّر فتح طرفية قاعدة البيانات',
    dbShellFailedNext: 'تأكد من تثبيت psql أو mysql ومن أن لهذا المشروع قاعدة بيانات.',
    dbAdminFailed: 'تعذّر فتح صفحة إدارة قاعدة البيانات',
    dbAdminManual: 'تعذّر فتح المتصفح. افتح هذا العنوان بنفسك:',
    deleteTitle: 'حذف هذا المشروع',
    deleteText: 'يزيله من DJAMP PRO. تبقى الملفات في مجلد المشروع كما هي.',
    deleteButton: 'حذف المشروع…',
  },
  domain: {
    domain: 'النطاق',
    domainHint: `الأسماء التي تنتهي بـ\u00A0${ltr('.test')} لا تتعارض أبدًا مع مواقع حقيقية.`,
    aliases: 'نطاقات أخرى',
    aliasesHint: 'افصل بينها بفواصل.',
    aliasesPlaceholder: 'api.my-project.test, admin.my-project.test',
    https: 'HTTPS',
    httpsHint: `افتح هذا الموقع بعنوان يبدأ بـ\u00A0${ltr('https://')}`,
    certificate: 'الشهادة',
    certificateTrusted: 'موثوقة على هذا الجهاز.',
    certificateUntrusted: 'غير موثوقة على هذا الجهاز بعد، لذلك تعرض المتصفحات تحذيرًا.',
    certificateSetUp: 'إعداد شهادة الجذر',
    opensAt: 'يفتح على',
    portNeeded: (port: number) => `يحتاج العنوان إلى ${ltr(`:${port}`)} حتى يعمل DJAMP Helper.`,
    portNeededStandardOff: (port: number) =>
      `يحتاج العنوان إلى ${ltr(`:${port}`)} لأن المنفذين القياسيين غير مستخدمين.`,
    setUpHelper: 'إعداد DJAMP Helper',
    proxySettings: 'إعدادات الوكيل',
    mode: 'وضع النطاق',
    modes: {
      local_only: `نطاقات محلية فقط (يوصى بـ\u00A0${ltr('.test')})`,
      public_override: 'تجاوز النطاقات العامة (متقدم وفيه مخاطرة)',
    },
    publicDetected:
      'هذا نطاق حقيقي على الإنترنت. عند الحفظ يفعّل DJAMP PRO تجاوز النطاقات العامة نيابة عنك.',
    publicWarning:
      'ما دام التجاوز مفعّلًا، يفتح هذا الجهاز مشروعك بدلًا من الموقع الحقيقي. وقد ترفض بعض المتصفحات فتحه.',
  },
  python: {
    settingsModule: 'وحدة الإعدادات',
    settingsModuleHint: 'إعدادات Django التي يعمل بها المشروع، مثل config.settings.',
    appModule: 'وحدة التطبيق',
    appModuleHint: 'مكان كائن التطبيق بصيغة module:variable، مثل main:app.',
    runsWith: 'يعمل بواسطة',
    runtimes: {
      uv: 'uv (موصى به)',
      conda: 'بيئة Conda',
      system: 'Python الخاص بالنظام',
      custom: 'مفسر مخصص',
    },
    runtimeHints: {
      uv: 'ينشئ DJAMP PRO بيئة للمشروع ويثبّت حزمه فيها.',
      conda: 'يجب أن تحتوي البيئة مسبقًا على حزم المشروع.',
      system: 'يستخدم python3 الموجود على هذا الجهاز مع الحزم المثبتة له.',
      custom: 'يجب أن تكون حزم المشروع مثبتة مسبقًا مع المفسر الذي تختاره.',
    },
    switchTitle: 'يمكن لهذا المشروع استخدام uv بدلًا من Conda',
    switchText: (env: string) =>
      [
        'يحدد DJAMP PRO الحزم التي يحتاجها المشروع ويثبّتها في بيئة خاصة به.',
        env && `إذا لم تكن في المشروع قائمة بحزمه، فستؤخذ الإصدارات من بيئة Conda المسماة ${iso(env)}.`,
        'تبقى بيئات Conda لديك كما هي، ويمكنك العودة إليها من هنا في أي وقت.',
      ]
        .filter(Boolean)
        .join(' '),
    switch: 'الانتقال إلى uv',
    switchAndRestart: 'الانتقال إلى uv وإعادة التشغيل',
    switchAndStart: 'الانتقال إلى uv والتشغيل',
    switched: (name: string) => `انتقل ${iso(name)} إلى uv`,
    switchedNext: 'تُنشأ بيئته عند التشغيل التالي، وقد يستغرق ذلك بضع دقائق.',
    environmentFolder: 'مجلد البيئة',
    version: 'إصدار Python',
    condaEnv: 'بيئة Conda',
    interpreter: 'المفسر',
    debug: 'وضع التصحيح',
    debugHint: 'اعرض صفحات أخطاء مفصلة أثناء التطوير.',
    port: 'المنفذ الداخلي',
    portHint: 'يستجيب المشروع على هذا المنفذ، ويوجّه الوكيل عنوانه إليه.',
  },
  database: {
    type: 'النوع',
    server: 'الخادم',
    name: 'قاعدة البيانات',
    user: 'المستخدم',
    actions: 'فتح بواسطة',
    adminPostgresOnly: 'تعمل إدارة قاعدة البيانات مع مشاريع PostgreSQL فقط.',
    source: `يقرأ DJAMP PRO اسم قاعدة البيانات والمستخدم وكلمة المرور من ملف ${ltr('.env')} الخاص بالمشروع.`,
    namedServer: `يحدد ملف ${ltr('.env')} الخاص بالمشروع هذا الخادم، لذلك يعمل تلقائيًا مع تشغيل المشروع.`,
    otherServer: (name: string, own: string) =>
      `يحدد ملف ${ltr('.env')} الخاص بالمشروع هذا الخادم، لذلك لا يتدخل DJAMP PRO فيه. لاستخدام ${name} الذي يشغّله DJAMP PRO، وله بيانات خاصة به، غيّر العنوان في الملف إلى ${ltr(own)}.`,
    redisHint: 'للذاكرة المؤقتة أو لاستخدامه مع Celery. يعمل تلقائيًا مع تشغيل المشروع.',
    redisAddress: 'يمكن للمشروع قراءة هذا العنوان من REDIS_URL.',
    noneTitle: 'لا توجد قاعدة بيانات مُدارة',
    noneText: 'يستخدم هذا المشروع SQLite أو قاعدة بيانات تشغّلها بنفسك.',
  },
  environment: {
    intro: `مقروءة من ملف ${ltr('.env')} الخاص بالمشروع. كلمات المرور والمفاتيح مخفية.`,
    editHint: `عدّل ملف ${ltr('.env')} لتغيير أي قيمة.`,
    emptyTitle: 'لا توجد متغيرات بيئة',
    emptyText: `لا يوجد ملف ${ltr('.env')} في المشروع، أو أن الملف فارغ.`,
    name: 'الاسم',
    value: 'القيمة',
  },
  logs: {
    sourceLabel: 'السجل',
    sources: {
      django: 'التطبيق',
      proxy: 'الوكيل',
      database: 'قاعدة البيانات',
    },
    live: 'تحديث تلقائي',
    paused: 'التحديث متوقف',
    copy: 'نسخ السجل',
    jump: 'الانتقال إلى الأحدث',
    empty: 'لا يوجد شيء هنا بعد. تظهر الأسطر عند تشغيل المشروع.',
    emptyProxy: 'لا يوجد شيء هنا بعد. تظهر الأسطر عندما يعالج الوكيل طلبًا.',
    emptyDatabase: 'لا يوجد شيء هنا بعد. تظهر الأسطر عند تشغيل قاعدة بيانات المشروع.',
    failed: 'تعذّرت قراءة السجل.',
  },
  form: {
    unsaved: 'لديك تغييرات غير محفوظة.',
    restartNote: (name: string) => `يُعاد تشغيل ${iso(name)} ليستخدمها.`,
    save: 'حفظ',
    saveAndRestart: 'حفظ وإعادة التشغيل',
    notSavedYet: 'لم يتم الحفظ بعد لأن عملية أخرى جارية. احفظ مرة أخرى عند انتهائها.',
    saved: 'تم حفظ التغييرات',
    saveFailed: 'تعذّر حفظ التغييرات',
    fixFirst: 'راجع الحقول المحددة أولًا.',
    nameRequired: 'أدخل اسمًا للمشروع.',
    domainRequired: 'أدخل نطاقًا، مثل my-project.test.',
    domainInvalid: 'استخدم الحروف الإنجليزية والأرقام والشرطات والنقاط فقط.',
    domainTaken: (name: string) => `يستخدم ${iso(name)} هذا النطاق.`,
    moduleRequired: 'أدخل وحدة التطبيق، مثل main:app.',
    portInvalid: 'أدخل رقمًا من 1024 إلى 65535.',
    portReserved: 'يستخدم DJAMP PRO هذا المنفذ بنفسه. اختر منفذًا آخر.',
    portShared: (name: string) => `يستخدم ${iso(name)} هذا المنفذ أيضًا. يمكن تشغيل أحدهما فقط في الوقت نفسه.`,
    portTaken: (name: string, port: string) =>
      `يستخدم برنامج آخر المنفذ ${port}، لذلك ما زال ${iso(name)} يعمل كما كان. اختر منفذًا آخر، أو أغلق ذلك البرنامج واحفظ مرة أخرى.`,
    condaRequired: 'أدخل اسم بيئة Conda.',
    interpreterRequired: 'أدخل مسار مفسر Python.',
  },
  notices: {
    startTitle: (name: string) => `تعذّر تشغيل ${iso(name)}`,
    startCauses: {
      other: 'توقف قبل أن يبدأ بالاستجابة. توضّح آخر أسطر السجل السبب عادةً.',
      uv: 'يشغّل DJAMP PRO هذا المشروع بواسطة uv، لكن uv غير مثبت أو تعذّر العثور عليه. ثبّت uv ثم حاول مرة أخرى.',
      offline: 'تعذّر تنزيل حزم Python الخاصة بالمشروع. تأكد من اتصالك بالإنترنت ثم حاول مرة أخرى.',
      environment: 'تعذّر على DJAMP PRO تثبيت حزم Python التي يحتاجها المشروع. توضّح التفاصيل السبب.',
      conda: 'تعذّر على DJAMP PRO استخدام بيئة Conda الخاصة بالمشروع. تأكد من تثبيت Conda ومن وجود البيئة.',
      interpreter: 'تعذّر على DJAMP PRO استخدام مفسر Python المحدد لهذا المشروع. تأكد من أنه ما زال موجودًا، أو اختر غيره.',
      managePy: 'لم يعد مجلد المشروع يحتوي على manage.py. إذا نقلت المشروع، فاحذفه هنا وأضفه مرة أخرى من مجلده الجديد.',
      databaseMissing: (name: string) =>
        `يحتاج هذا المشروع إلى ${name}، وهو غير مثبت بعد. يمكنك تثبيته من (قواعد البيانات).`,
      databaseFailed: (name: string) =>
        `يحتاج هذا المشروع إلى ${name}، لكن تعذّر على DJAMP PRO تشغيله. توضّح التفاصيل السبب.`,
      databaseNotReady: (name: string) =>
        `يعمل ${name}، لكن تعذّر على DJAMP PRO تجهيز قاعدة بيانات هذا المشروع فيه. توضّح التفاصيل السبب.`,
      serverSilent: (name: string, address: string, own: string) =>
        `يحدد ملف ${ltr('.env')} الخاص بالمشروع خادم ${name} على العنوان ${ltr(address)}، لكنه لا يستجيب. شغّل ذلك الخادم، أو غيّر العنوان في الملف إلى ${ltr(own)} لاستخدام الخادم الذي يشغّله DJAMP PRO.`,
      appModule: 'وحدة التطبيق غير مكتوبة بشكل صحيح. يجب أن تكون مثل main:app.',
      package: (name: string) => `حزمة Python المسماة ${iso(name)} مفقودة. أضفها إلى متطلبات المشروع ثم حاول مرة أخرى.`,
      packageElsewhere: (name: string) =>
        `حزمة Python المسماة ${iso(name)} مفقودة. ثبّتها في البيئة التي يعمل بها المشروع ثم حاول مرة أخرى.`,
      port: 'استخدم برنامج آخر منفذ المشروع. أغلق ذلك البرنامج، أو اختر للمشروع منفذًا آخر.',
      noAnswer: 'توقفت خدمة الخلفية عن الاستجابة. حاول مرة أخرى.',
      domain: 'نطاق المشروع غير مسموح بصيغته الحالية. راجع تبويب (النطاق وHTTPS).',
    },
    switchInstead: 'أو انتقل إلى uv ليثبّت DJAMP PRO ما يحتاجه المشروع.',
    installUv: 'طريقة تثبيت uv',
    openDatabases: 'فتح قواعد البيانات',
    viewEnvironment: 'عرض متغيرات البيئة',
    changeModule: 'تغيير وحدة التطبيق',
    changePython: 'تغيير Python',
    changeDomain: 'تغيير النطاق',
    portTitle: (port: number) => `المنفذ ${port} مستخدم`,
    portText: (name: string, port: number) =>
      `يستجيب برنامج آخر على المنفذ ${port}، لذلك لا يمكن تشغيل ${iso(name)}. أغلق ذلك البرنامج، أو اختر للمشروع منفذًا آخر.`,
    changePort: 'تغيير المنفذ',
    stopTitle: (name: string) => `تعذّر إيقاف ${iso(name)}`,
    stopText: 'حاول مرة أخرى. إن استمر في العمل، فأغلق DJAMP PRO وافتحه من جديد.',
    crashedTitle: (name: string) => `لا يستجيب ${iso(name)}`,
    crashedText: (port: number) =>
      `المشروع قيد التشغيل، لكن لا شيء يستجيب على المنفذ ${port}. توضّح السجلات السبب عادةً.`,
    viewLogs: 'عرض السجلات',
    proxyTitle: 'الوكيل لا يعمل',
    proxyText: (address: string) => `المشروع يعمل، لكن لن يُفتح ${ltr(address)} حتى يعود الوكيل.`,
    startProxy: 'تشغيل الوكيل',
    standardPortsTitle: 'المنفذان 80 و443 غير متاحين',
    standardPortsText: (address: string) =>
      `يستخدمهما على الأرجح برنامج آخر، لذلك يُفتح المشروع حاليًا على العنوان ${ltr(address)}. أغلق ذلك البرنامج ثم حاول مرة أخرى.`,
    hostsTitle: (domain: string) => `لا يعرف هذا الجهاز مكان ${ltr(domain)} بعد`,
    hostsText: 'تعذّر على DJAMP PRO إضافة النطاق إلى ملف hosts، لذلك قد لا يُفتح الموقع.',
    certificateTitle: 'سيعرض متصفحك تحذيرًا لهذا الموقع',
    certificateText: 'شهادة الجذر الخاصة بـ\u00A0DJAMP PRO غير موثوقة على هذا الجهاز بعد.',
    noCertificateTitle: (domain: string) => `لا توجد شهادة للنطاق ${ltr(domain)}`,
    noCertificateText: `تعذّر على DJAMP PRO إنشاؤها، لذلك قد لا تعمل عناوين ${ltr('https://')}. أعد تشغيل المشروع للمحاولة مرة أخرى.`,
    modulesTitle: 'لم يثبّت DJAMP PRO كل ما يستورده المشروع',
    modulesText: (names: string[], file: string) =>
      `لا يعرف إلى أي حزم تنتمي هذه الوحدات: ${names.map(ltr).join('، ')}. إن كان المشروع يحتاجها، فأضف حزمها إلى ${ltr(file)} ثم أعد تشغيله.`,
    modulesUv: (names: string[], file: string) =>
      `لا يعرف إلى أي حزم تنتمي هذه الوحدات: ${names.map(ltr).join('، ')}. إن كان المشروع يحتاجها، فأضف حزمها بالأمر ${ltr('uv add')} في المجلد الذي يحتوي على ${ltr(file)}، ثم أعد تشغيل المشروع. لا يكفي تعديل هذا الملف وحده.`,
    addedTitle: 'ثبّت DJAMP PRO حزمًا لا يذكرها المشروع',
    addedText: (names: string[], file: string) =>
      `يحتاج التطبيق أيضًا إلى ${listOf(names.map(ltr), '، ', ' و')}، لكن الملف ${ltr(file)} لا يذكر ذلك. أضفها إليه ليعمل المشروع على أجهزة أخرى أيضًا.`,
    addedUv: (names: string[], file: string) =>
      `يحتاج التطبيق أيضًا إلى ${listOf(names.map(ltr), '، ', ' و')}، لكن الملف ${ltr(file)} لا يذكر ذلك. أضفها بالأمر ${ltr('uv add')} في المجلد الذي يحتوي على هذا الملف، ليعمل المشروع على أجهزة أخرى أيضًا.`,
    addedNoList: (names: string[], file: string) =>
      `لا توجد في المشروع قائمة بحزمه، لذلك ثبّت DJAMP PRO ما تستخدمه شيفرته: ${names.map(ltr).join('، ')}. اكتبها في الملف ${ltr(file)} ليعمل المشروع على أجهزة أخرى أيضًا.`,
    copyNames: 'نسخ الأسماء',
    openEditor: 'فتح في المحرر',
    openTerminal: 'فتح الطرفية',
    setUp: 'إعداد',
    sharedPortTitle: (name: string) => `يستخدم ${iso(name)} المنفذ نفسه`,
    sharedPortText: (port: number) => `يستخدم المشروعان المنفذ ${port}، لذلك يمكن تشغيل أحدهما فقط في الوقت نفسه.`,
  },
  add: {
    title: 'إضافة مشروع',
    folderTitle: 'في أي مجلد يوجد مشروعك؟',
    folderText: 'اختر المجلد الذي يحتوي على manage.py، أو على الملف الذي ينشئ تطبيق FastAPI أو Flask.',
    chooseFolder: 'اختيار المجلد…',
    pickerTitle: 'اختر مجلد مشروع',
    typePath: 'أو اكتب مساره',
    detecting: 'نتعرّف على مشروعك…',
    notFoundTitle: 'لا يوجد مشروع Django أو FastAPI أو Flask هنا',
    notFoundText: 'تأكد من أنه المجلد الذي يحتوي على manage.py أو على الملف الذي ينشئ تطبيقك.',
    detectionTimedOut: 'استغرق هذا وقتًا طويلًا. تأكد من أن المجلد ليس على قرص بطيء ثم حاول مرة أخرى.',
    pickerFailed: 'تعذّر فتح نافذة اختيار المجلد. اكتب المسار بدلًا من ذلك.',
    found: (framework: string) => `عثرنا على مشروع ${framework}`,
    changeFolder: 'تغيير المجلد',
    databaseTitle: 'قاعدة البيانات',
    databases: {
      postgres: 'يشغّلها DJAMP PRO نيابة عنك.',
      mysql: 'يشغّلها DJAMP PRO نيابة عنك.',
      none: 'SQLite، أو قاعدة بيانات تشغّلها بنفسك.',
    },
    databaseNotes: {
      postgres: `يقرأ DJAMP PRO الاسم والمستخدم وكلمة المرور من ملف ${ltr('.env')} الخاص بالمشروع، ويضيف إليه كتلة مميزة توجّه DB_HOST وDB_PORT إلى هذا الجهاز.`,
      mysql: `يقرأ DJAMP PRO الاسم والمستخدم وكلمة المرور من ملف ${ltr('.env')} الخاص بالمشروع، ويضيف إليه ما ينقصه في كتلة مميزة. وإذا كان الملف يحدد خادم MySQL خاصًا بك، يستمر المشروع في استخدامه.`,
    },
    moreOptions: 'خيارات أخرى',
    submit: 'إضافة المشروع',
    submitting: 'جارٍ الإضافة…',
    failed: 'تعذّرت إضافة المشروع',
    added: (name: string) => `تمت إضافة ${iso(name)}`,
  },
  remove: {
    title: (name: string) => `حذف ${iso(name)}؟`,
    text: 'يزيل هذا المشروع من DJAMP PRO. تبقى الملفات في مجلد المشروع كما هي.',
    running: 'المشروع يعمل الآن وسيتم إيقافه.',
    typeName: (name: string) => `اكتب (${iso(name)}) للتأكيد`,
    submit: 'حذف المشروع',
    submitting: 'جارٍ الحذف…',
    failed: 'تعذّر حذف المشروع',
  },
  toasts: {
    started: (name: string) => `${iso(name)} يعمل الآن`,
    environment: ({ python, packages, source }) => {
      const count = {
        zero: 'دون حزم',
        one: 'مع حزمة واحدة',
        two: 'مع حزمتين',
        few: `مع ${packages}\u00A0حزم`,
        many: `مع ${packages}\u00A0حزمة`,
        other: `مع ${packages}\u00A0حزمة`,
      }[arabicPlural.select(packages)];
      const origin = describeSource(source, {
        code: 'شيفرة المشروع',
        conda: (name) => `بيئة Conda المسماة ${iso(name)}`,
        folder: (name) => `المجلد ${ltr(name)}`,
        file: ltr,
      });
      return `يستخدم ${ltr(`Python ${python}`)} ${count}، بناءً على ${origin}.`;
    },
    stopped: (name: string) => `تم إيقاف ${iso(name)}`,
    restarted: (name: string) => `أُعيد تشغيل ${iso(name)}`,
    startFailed: (name: string) => `تعذّر تشغيل ${iso(name)}`,
    stopFailed: (name: string) => `تعذّر إيقاف ${iso(name)}`,
    startFailedNext: 'اختر المشروع لمعرفة السبب.',
    deleted: (name: string) => `حُذف ${iso(name)} من DJAMP PRO`,
  },
  settings: {
    title: 'الإعدادات',
    subtitle: 'خاصة بـ\u00A0DJAMP PRO وبجميع مشاريعك',
    tabsLabel: 'الإعدادات',
    tabs: {
      general: 'عام',
      proxy: 'الوكيل',
      domains: 'النطاقات',
      helper: 'DJAMP Helper',
      rootCa: 'شهادة الجذر',
    },
    unavailable: 'تتوفر هذه الإعدادات بعد اكتمال تشغيل DJAMP PRO.',
    loadFailed: 'تعذّر تحميل الإعدادات.',
    timedOut: 'استغرق هذا وقتًا طويلًا. حاول مرة أخرى.',
    saveAndApply: 'حفظ وتطبيق',
    saved: 'تم حفظ الإعدادات وتطبيقها',
    saveFailed: 'تعذّر حفظ الإعدادات',
    applyFailed: 'حُفظت الإعدادات، لكن تعذّرت إعادة تشغيل الوكيل',
    appearance: 'المظهر',
    appearanceHint: 'خيار النظام يتبع مظهر جهازك.',
    language: 'اللغة',
    status: 'الحالة',
    proxyIntro: `يصل الوكيل عناوين مثل ${ltr('https://my-project.test')} بمشاريعك. يبدأ تلقائيًا مع أول مشروع تشغّله.`,
    proxyStates: {
      unknown: 'جارٍ التحقق…',
      running: 'يعمل',
      idle: 'خامل. يبدأ مع أول مشروع تشغّله.',
      down: 'لا يعمل',
    },
    proxyListening: (httpPort: number, httpsPort: number) =>
      `يستمع على المنفذ ${httpPort} لـ\u00A0HTTP والمنفذ ${httpsPort} لـ\u00A0HTTPS.`,
    standardPorts: 'المنفذان 80 و443',
    standardActive: 'مستخدمان. تُفتح مواقعك دون رقم منفذ.',
    standardInactive: 'غير مستخدمين. تحتاج مواقعك إلى رقم منفذ.',
    standardIdle: 'متاحان حتى يبدأ أول مشروع تشغّله.',
    enableStandardPorts: 'تفعيل المنفذين القياسيين 80 و443',
    enableStandardPortsHint: 'يسمح بفتح مواقعك دون رقم منفذ. يتطلب DJAMP Helper.',
    httpPort: 'منفذ HTTP',
    httpsPort: 'منفذ HTTPS',
    portInvalid: 'أدخل رقمًا من 1 إلى 65535.',
    portsDiffer: 'استخدم منفذين مختلفين.',
    reloadProxy: 'إعادة تحميل الوكيل',
    releasePorts: 'تحرير المنفذين 80 و443 الآن',
    releaseConfirm:
      'يتوقف DJAMP PRO عن استخدام المنفذين 80 و443، لذلك تحتاج مواقعك إلى رقم منفذ حتى تعيد تحميل الوكيل.',
    proxyReloaded: 'أُعيد تحميل الوكيل',
    proxyReloadFailed: 'تعذّرت إعادة تحميل الوكيل',
    portsReleased: 'تم تحرير المنفذين 80 و443',
    portsReleaseFailed: 'تعذّر تحرير المنفذين 80 و443',
    domainsIntro: `يضيف DJAMP PRO نطاقات مشاريعك إلى ملف hosts (${ltr('/etc/hosts')}) ليعرف هذا الجهاز مكانها.`,
    hostsFile: 'ملف hosts',
    syncHosts: 'مزامنة ملف hosts الآن',
    clearHosts: 'مسح إدخالات hosts',
    clearConfirm: `يزيل هذا كل إدخالات DJAMP PRO من ملف hosts (${ltr('/etc/hosts')}). لن تُفتح مواقعك حتى تزامن الملف مرة أخرى.`,
    hostsSynced: 'تم تحديث ملف hosts',
    hostsSyncFailed: 'تعذّر تحديث ملف hosts',
    hostsCleared: 'أُزيلت إدخالات DJAMP PRO من ملف hosts',
    hostsClearFailed: 'تعذّر مسح إدخالات ملف hosts',
    allowPublic: 'السماح بتجاوز النطاقات العامة',
    allowPublicHint: 'فيه مخاطرة. ما دام أحد مشاريعك يستخدم نطاقًا حقيقيًا، لا يستطيع هذا الجهاز فتح الموقع الحقيقي.',
    restoreOnQuit: 'التراجع عن تغييرات النظام عند الإغلاق',
    restoreOnQuitHint: 'عند إغلاق التطبيق، أزل إدخالات hosts وحرر المنفذين 80 و443.',
    helperIntro:
      'خدمة نظام صغيرة. بوجودها تُفتح مواقعك دون رقم منفذ، ويحدّث DJAMP PRO ملف hosts دون طلب كلمة المرور في كل مرة.',
    helperStates: {
      unknown: 'جارٍ التحقق…',
      running: 'مثبت ويعمل',
      stopped: 'مثبت، لكنه لا يعمل',
      missing: 'غير مثبت',
    },
    installHelper: 'تثبيت Helper',
    uninstallHelper: 'إزالة Helper',
    installHelperConfirm:
      'يثبّت هذا خدمة نظام صغيرة تحدّث ملف hosts وتستخدم المنفذين 80 و443. يطلب macOS كلمة مرور المسؤول مرة واحدة.',
    uninstallHelperConfirm: `يُحرَّر المنفذان 80 و443، لذلك تحتاج مواقعك إلى رقم منفذ مثل ${ltr(':8443')}. وقد يطلب DJAMP PRO كلمة المرور مرة أخرى عند تحديث ملف hosts.`,
    helperInstalled: 'تم تثبيت DJAMP Helper وهو يعمل الآن',
    helperNotRunningYet: 'تم تثبيت DJAMP Helper لكنه لا يعمل بعد',
    helperNotRunningNext: 'اختر (تثبيت Helper) مرة أخرى.',
    helperInstallFailed: 'تعذّر تثبيت DJAMP Helper',
    helperInstallFailedNext: 'ما زالت مواقعك تعمل، مع رقم منفذ في عناوينها. توضّح التفاصيل أدناه ما حدث.',
    helperUninstalled: 'تمت إزالة DJAMP Helper',
    helperUninstallFailed: 'تعذّرت إزالة DJAMP Helper',
    helperPortsFailed: 'تم تثبيت DJAMP Helper، لكن المنفذين 80 و443 غير مستخدمين بعد',
    rootCaIntro:
      'يوقّع DJAMP PRO شهادات HTTPS لمواقعك المحلية بنفسه. تقبلها المتصفحات عندما يثق هذا الجهاز بشهادة الجذر الخاصة بـ\u00A0DJAMP PRO، وتسمى أيضًا Root CA.',
    rootCaStates: {
      unknown: 'جارٍ التحقق…',
      trusted: 'موثوقة على هذا الجهاز',
      untrusted: 'غير موثوقة على هذا الجهاز',
    },
    installRootCa: 'تثبيت Root CA',
    uninstallRootCa: 'إزالة Root CA',
    installRootCaConfirm:
      'يضيف هذا شهادة الجذر الخاصة بـ\u00A0DJAMP PRO إلى الشهادات الموثوقة في سلاسل المفاتيح لديك. يطلب macOS كلمة مرور المسؤول.',
    uninstallRootCaConfirm: `يزيل هذا شهادة الجذر الخاصة بـ\u00A0DJAMP PRO من سلاسل المفاتيح لديك، فتعود المتصفحات إلى التحذير من مواقعك المحلية التي تبدأ بـ\u00A0${ltr('https://')}. وقد يطلب macOS كلمة مرور المسؤول.`,
    rootCaInstalled: 'تم تثبيت شهادة الجذر وأصبحت موثوقة',
    rootCaInstallFailed: 'تعذّر تثبيت شهادة الجذر',
    rootCaUninstalled: 'تمت إزالة شهادة الجذر',
    rootCaUninstallFailed: 'تعذّرت إزالة شهادة الجذر',
  },
};

export const messages: Record<Locale, Messages> = {
  en: enMessages,
  ar: arMessages,
};

export interface I18nContextValue {
  locale: Locale;
  direction: Direction;
  setLocale: (locale: Locale) => void;
  t: Messages;
}

export const I18nContext = createContext<I18nContextValue | null>(null);

export function getInitialLocale(): Locale {
  if (typeof window === 'undefined') {
    return 'en';
  }

  const savedLocale = window.localStorage.getItem(STORAGE_KEY);
  return savedLocale === 'ar' ? 'ar' : 'en';
}

export function getDirection(locale: Locale): Direction {
  return locale === 'ar' ? 'rtl' : 'ltr';
}

export function useI18n() {
  const context = useContext(I18nContext);

  if (!context) {
    throw new Error('useI18n must be used within an I18nProvider');
  }

  return context;
}
