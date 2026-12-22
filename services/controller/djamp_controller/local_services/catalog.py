"""The services DJAMP PRO offers, in the order the interface shows them."""

from __future__ import annotations

from ..models import MANAGED_MYSQL_PORT, MANAGED_POSTGRES_PORT, MANAGED_REDIS_PORT
from .chroma import ChromaService
from .manager import ServiceManager
from .mysql import MySQLService
from .opensearch import OpenSearchService
from .postgres import PostgresService
from .qdrant import QdrantService
from .redis import RedisService

MANAGER = ServiceManager(
    [
        PostgresService(MANAGED_POSTGRES_PORT),
        MySQLService(MANAGED_MYSQL_PORT),
        RedisService(MANAGED_REDIS_PORT),
        QdrantService(6343, grpc_port=6344),
        ChromaService(18000),
        OpenSearchService(9210, transport_port=9310),
    ]
)
