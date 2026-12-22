from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field

# Default managed service ports (MAMP-style, avoids clobbering system services).
MANAGED_POSTGRES_PORT = 54329
MANAGED_MYSQL_PORT = 33069
MANAGED_REDIS_PORT = 6389

# Supported project frameworks. "asgi"/"wsgi" cover any generic app served by uvicorn.
Framework = Literal["django", "fastapi", "flask", "asgi", "wsgi"]
SUPPORTED_FRAMEWORKS = ("django", "fastapi", "flask", "asgi", "wsgi")


class DatabaseConfig(BaseModel):
    type: Literal["postgres", "mysql", "none"] = "none"
    port: int = MANAGED_POSTGRES_PORT
    name: str = ""
    username: str = ""
    password: str = ""


class CacheConfig(BaseModel):
    type: Literal["redis", "none"] = "none"
    port: int = MANAGED_REDIS_PORT


class ProjectService(BaseModel):
    """A MySQL or Redis server that a project uses."""

    id: Literal["mysql", "redis"]
    address: str
    # Whether it is DJAMP PRO's own, which starts with the project.
    managed: bool
    # Whether the project's `.env` names it.
    named: bool


class Project(BaseModel):
    id: str
    name: str
    path: str
    framework: Framework = "django"
    settingsModule: str = ""
    # Import path of the app object for non-Django projects, e.g. "main:app".
    appModule: str = ""
    domain: str
    aliases: List[str] = Field(default_factory=list)
    port: int = 8000
    pythonVersion: str = "3.11"
    venvPath: str = ""
    debug: bool = True
    allowedHosts: List[str] = Field(default_factory=list)
    httpsEnabled: bool = True
    certificatePath: str = ""
    staticPath: str = "static"
    mediaPath: str = "media"
    database: DatabaseConfig = Field(default_factory=DatabaseConfig)
    cache: CacheConfig = Field(default_factory=CacheConfig)
    status: Literal["stopped", "starting", "running", "stopping", "error"] = "stopped"
    environmentVars: Dict[str, str] = Field(default_factory=dict)
    # Worked out from the settings and the `.env` whenever the window asks, never stored.
    services: List[ProjectService] = Field(default_factory=list)
    createdAt: str
    runtimeMode: Literal["uv", "conda", "system", "custom"] = "uv"
    condaEnv: str = ""
    customInterpreter: str = ""
    domainMode: Literal["local_only", "public_override"] = "local_only"


class AppSettings(BaseModel):
    caInstalled: bool = False
    defaultPython: str = "3.11"
    autoStartProjects: List[str] = Field(default_factory=list)
    proxyPort: int = 8443
    proxyHttpPort: int = 8080
    anyDomainOverrideEnabled: bool = False
    standardPortsEnabled: bool = True
    restoreOnQuit: bool = True
    # Local services that start whenever the app is opened.
    servicesOnLaunch: List[str] = Field(default_factory=list)
    # The version line a user switched a service to, such as {"postgres": "18"}.
    # Without an entry the existing data folder decides.
    serviceVersions: Dict[str, str] = Field(default_factory=dict)


class Registry(BaseModel):
    projects: List[Project] = Field(default_factory=list)
    settings: AppSettings = Field(default_factory=AppSettings)


class CommandResult(BaseModel):
    success: bool
    output: str = ""
    error: str = ""
    # Degraded-but-working conditions (e.g. proxy running without ports
    # 80/443): the operation succeeded, but the user should be told.
    warning: str = ""


class ProjectEnvironment(BaseModel):
    """What a project's uv environment holds, and how that was decided."""

    # Whether this start built the environment or changed it.
    created: bool = False
    python: str = ""
    # Where the packages come from: a file of the project, an environment it ran
    # in before, or "code" when only the code says what is needed.
    source: str = ""
    packages: int = 0
    # Packages the app needs that the project does not declare.
    added: List[str] = Field(default_factory=list)
    # Modules the app uses that were not installed, because it is not known which
    # package provides them.
    notRecognized: List[str] = Field(default_factory=list)


class DetectionResult(BaseModel):
    found: bool
    framework: str = ""
    managePyPath: Optional[str] = None
    settingsModules: List[str] = Field(default_factory=list)
    appModules: List[str] = Field(default_factory=list)


class CertificateInfo(BaseModel):
    domain: str
    certificatePath: str = ""
    keyPath: str = ""
    expiresAt: str = ""
    isValid: bool = False


class ProxyStatus(BaseModel):
    proxyHttpPort: int
    proxyPort: int
    standardPortsEnabled: bool
    standardHttpActive: bool
    standardHttpsActive: bool
    proxyHttpActive: bool
    proxyHttpsActive: bool


class UpdateSettingsPayload(BaseModel):
    settings: Dict[str, Any]


class UpdateProjectPayload(BaseModel):
    id: str
    updates: Dict[str, Any]


class AddProjectPayload(BaseModel):
    project: Dict[str, Any]


class DomainPayload(BaseModel):
    domain: str


class CreateVenvPayload(BaseModel):
    path: str
    pythonVersion: str = "3.11"


class InstallDependenciesPayload(BaseModel):
    projectId: str


class ShellPayload(BaseModel):
    project_id: str


class CreateSuperuserPayload(BaseModel):
    username: str
    email: str
