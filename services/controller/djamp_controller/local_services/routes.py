"""The API behind the Services screen."""

from __future__ import annotations

import asyncio
from typing import Any, Coroutine, Dict, List, Literal, Optional, Set

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from ..models import AppSettings, Registry
from ..paths import _tail_file, service_log_path
from ..registry import mutate_registry, read_registry
from .base import ServiceProblem
from .catalog import MANAGER

# The desktop app gives up on a call after 45 seconds. An operation that needs longer
# carries on, and the interface follows it through the service's state.
_ANSWER_WITHIN = 25.0

_OPERATIONS: Set["asyncio.Task[Any]"] = set()


def _refuse_other_websites(request: Request) -> None:
    """Browsers let any web page send requests to 127.0.0.1, but they name the page in
    `Origin`. These calls start programs and install software, so only the desktop
    app, which sends no origin, and its development page may make them."""
    origin = request.headers.get("origin")
    if origin is not None and origin != "http://localhost:1420":
        raise HTTPException(status_code=403, detail="Not allowed from this website")


router = APIRouter(prefix="/api/services", tags=["services"])
_CHANGES = [Depends(_refuse_other_websites)]


class ServiceChanges(BaseModel):
    startOnLaunch: Optional[bool] = None
    version: Optional[str] = None


def _known(service_id: str) -> str:
    if service_id not in MANAGER.service_ids:
        raise HTTPException(status_code=404, detail="Unknown service")
    return service_id


async def _settings() -> AppSettings:
    return (await read_registry()).settings


async def _overview() -> Dict[str, Any]:
    return await asyncio.to_thread(MANAGER.overview, await _settings())


async def _status(service_id: str) -> Dict[str, Any]:
    return await asyncio.to_thread(MANAGER.status, service_id, await _settings())


async def _operate(operation: Coroutine[Any, Any, Any]) -> None:
    """Wait for a start or stop, but not longer than the caller does. A problem is
    part of the state that is returned afterwards."""
    task = asyncio.ensure_future(operation)
    _OPERATIONS.add(task)

    def finished(done: "asyncio.Task[Any]") -> None:
        _OPERATIONS.discard(done)
        if not done.cancelled():
            done.exception()  # Collected here, so that asyncio does not report it.

    task.add_done_callback(finished)
    done, _ = await asyncio.wait({task}, timeout=_ANSWER_WITHIN)
    problem = task.exception() if done else None
    if problem is not None and not isinstance(problem, ServiceProblem):
        raise problem


@router.get("")
async def list_services() -> Dict[str, Any]:
    return await _overview()


@router.post("/start", dependencies=_CHANGES)
async def start_all_services() -> Dict[str, Any]:
    installed = [
        item["id"]
        for item in (await _overview())["services"]
        if item["state"] not in ("not_installed", "installing")
    ]
    versions = (await _settings()).serviceVersions
    await _operate(asyncio.to_thread(MANAGER.start_all, installed, versions))
    return await _overview()


@router.post("/stop", dependencies=_CHANGES)
async def stop_all_services() -> Dict[str, Any]:
    await _operate(asyncio.to_thread(MANAGER.stop_all))
    return await _overview()


@router.get("/{service_id}")
async def get_service(service_id: str) -> Dict[str, Any]:
    return await _status(_known(service_id))


@router.patch("/{service_id}", dependencies=_CHANGES)
async def change_service(service_id: str, changes: ServiceChanges) -> Dict[str, Any]:
    _known(service_id)
    if changes.version is not None:
        current = await _status(service_id)
        if changes.version not in [row["series"] for row in current["versions"]]:
            raise HTTPException(status_code=400, detail="This version is not available")
        if await asyncio.to_thread(MANAGER.is_running, service_id):
            raise HTTPException(
                status_code=409, detail="Stop the service before you change its version"
            )

    def mutator(registry: Registry) -> Registry:
        settings = registry.settings
        if changes.startOnLaunch is not None:
            others: List[str] = [name for name in settings.servicesOnLaunch if name != service_id]
            settings.servicesOnLaunch = [*others, service_id] if changes.startOnLaunch else others
        if changes.version is not None:
            settings.serviceVersions[service_id] = changes.version
        return registry

    await mutate_registry(mutator)
    if changes.version is not None:
        MANAGER.forget_problem(service_id)
    return await _status(service_id)


@router.post("/{service_id}/start", dependencies=_CHANGES)
async def start_service(service_id: str) -> Dict[str, Any]:
    _known(service_id)
    version = (await _settings()).serviceVersions.get(service_id, "")
    await _operate(asyncio.to_thread(MANAGER.start, service_id, version))
    return await _status(service_id)


@router.post("/{service_id}/stop", dependencies=_CHANGES)
async def stop_service(service_id: str) -> Dict[str, Any]:
    await _operate(asyncio.to_thread(MANAGER.stop, _known(service_id)))
    return await _status(service_id)


@router.post("/{service_id}/install", dependencies=_CHANGES)
async def install_service(service_id: str) -> Dict[str, Any]:
    """Begins an install. What stands in its way is part of the answer."""
    await asyncio.to_thread(MANAGER.install, _known(service_id))
    return await _status(service_id)


@router.delete("/{service_id}/install", dependencies=_CHANGES)
async def cancel_service_install(service_id: str) -> Dict[str, Any]:
    await asyncio.to_thread(MANAGER.cancel_install, _known(service_id))
    return await _status(service_id)


@router.get("/{service_id}/logs")
async def get_service_log(
    service_id: str, source: Literal["service", "install"] = "service"
) -> str:
    name = _known(service_id) if source == "service" else f"{_known(service_id)}-install"
    return await asyncio.to_thread(_tail_file, service_log_path(name), 20000)


async def open_services() -> None:
    """Runs in the background when the controller starts."""
    await asyncio.to_thread(MANAGER.open)
    settings = await _settings()
    await asyncio.to_thread(
        MANAGER.start_all, settings.servicesOnLaunch, settings.serviceVersions
    )
