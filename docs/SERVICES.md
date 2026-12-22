# Local services

DJAMP PRO can run the databases your projects need: **PostgreSQL**, **MySQL**, and **Redis**, and for search and AI projects **OpenSearch**, **Qdrant**, and **Chroma**. It works like the server list in MAMP PRO. Each service has its own port, data folder, and log, so it runs next to a database you already use and never touches it.

Click **Databases** in the sidebar to see all of them, with their state, version, port, data folder, and log. That is also where you:

- start and stop each one, or all at once;
- copy the address, or a few lines of Python that connect;
- turn on **Start with DJAMP PRO** for the ones you need every day;
- install a missing one.

PostgreSQL, MySQL, and Redis also start together with a project that uses them, see [Databases of your projects](#databases-of-your-projects). Start the others yourself, or turn on **Start with DJAMP PRO**. Quitting the app stops them all.

## Where the programs come from

DJAMP PRO does not bundle databases. It runs what [Homebrew](https://brew.sh) installed, and the **Install** button of a missing one runs `brew install` for you. Nothing is downloaded before you press it.

| Service | What Install runs | Port | Space on disk |
|---|---|---|---|
| PostgreSQL, with pgvector for AI projects | `brew install postgresql@18 pgvector` | 54329 | 250 MB |
| MySQL | `brew install mysql@8.4` | 33069 | 460 MB |
| Redis | `brew install redis` | 6389 | 60 MB |
| Qdrant | a recipe from DJAMP PRO, see [below](#qdrant-and-chroma) | 6343, and 6344 for gRPC | 95 MB |
| Chroma | a recipe from DJAMP PRO, see [below](#qdrant-and-chroma) | 18000 | 60 MB |
| OpenSearch | `brew install opensearch` | 9210, and 9310 for internal use | 840 MB |

The space is for a Mac that has nothing of it yet, and includes what a service depends on, such as Java for OpenSearch. DJAMP PRO refuses to install a service that does not fit on the disk. Homebrew normally keeps every file it downloaded for months; when DJAMP PRO installs something, the downloads are deleted right after it.

If you already have one of them from Homebrew, in any version, there is nothing to install. You do not need `brew services` or `brew link`: DJAMP PRO starts its own server from the same programs, on its own port and with its own data.

Homebrew builds pgvector for its newest PostgreSQL versions only. With an older version everything else works, but `CREATE EXTENSION vector` does not. The page of PostgreSQL then offers to install PostgreSQL 18 with pgvector next to your version, see [Versions](#versions).

Homebrew builds OpenSearch without plugins, so it does full-text search but no vector search. For vectors, use pgvector, Redis, Qdrant, or Chroma. Plugins that you add with `opensearch-plugin` work in DJAMP PRO too.

### Qdrant and Chroma

Homebrew itself does not have these two. (`brew install chroma` installs a different program, which colors source code.) DJAMP PRO brings a small Homebrew recipe for each. Their **Install** button:

1. puts the recipe into your Homebrew, in a collection called `mohamedmohana/djamp`;
2. runs `brew install mohamedmohana/djamp/qdrant` or `brew install mohamedmohana/djamp/chromadb`.

Homebrew then downloads the files that the Qdrant or Chroma project publishes on GitHub (about 38 MB and 61 MB), compares them with the checksum in the recipe, and installs them.

The version is fixed in the recipe, so `brew upgrade` does not change it. When an update of DJAMP PRO brings a newer one, run `brew uninstall qdrant` or `brew uninstall chromadb` and install it from DJAMP PRO again. Your data stays.

### What is not used

Postgres.app, the installers from mysql.com, MariaDB, and the databases inside MAMP.

Two well-known AI databases are not offered:

- **Weaviate** opens its internal ports to your whole network and has no setting that prevents it.
- **Milvus** needs Docker. For development there is Milvus Lite, which needs no service at all: add `pymilvus[milvus-lite]` to your project and open a file with `MilvusClient("./milvus.db")`. Only one process can have the file open at a time.

## How to connect

All of them listen on `127.0.0.1` only, so nothing outside your Mac can reach them.

| Service | User | Password | Address |
|---|---|---|---|
| PostgreSQL | your macOS user name | none | `postgresql://<user>@127.0.0.1:54329/postgres` |
| MySQL | `root` | none | `mysql://root@127.0.0.1:33069/` |
| Redis | none | none | `redis://127.0.0.1:6389/0` |
| Qdrant | none | none | `http://127.0.0.1:6343`, dashboard at `http://127.0.0.1:6343/dashboard` |
| Chroma | none | none | `http://127.0.0.1:18000` |
| OpenSearch | none | none | `http://127.0.0.1:9210` |

Because there is no password, every program on your Mac can connect. That is fine for development data, but do not keep anything confidential in them. Qdrant, Chroma and OpenSearch can be opened in a browser, but none of them lets other websites read its data (CORS is off).

In Python, Qdrant and Chroma look like this:

```python
from qdrant_client import QdrantClient

client = QdrantClient(url="http://127.0.0.1:6343", grpc_port=6344)
```

```python
import chromadb

client = chromadb.HttpClient(host="127.0.0.1", port=18000)
```

## Databases of your projects

A project uses PostgreSQL or MySQL if you chose it when you added the project. Redis has a switch of its own, there and on the project's **Database** tab. When the project starts, DJAMP PRO:

1. starts these databases, unless they are running already;
2. creates the project's database and user in PostgreSQL or MySQL if they are missing, with the name, user, and password from the project's `.env`;
3. gives the project the addresses, as environment variables.

| Database | Variables |
|---|---|
| PostgreSQL, MySQL | `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DATABASE_URL` |
| Redis | `REDIS_HOST`, `REDIS_PORT`, `REDIS_URL` |

The variables are also added to the `.env`, in a marked block at its end, so that commands in your own terminal find the same databases. For MySQL and Redis the block only contains what your own lines do not say. If those use other names, such as `MYSQL_DATABASE`, the project gets these too.

If your own lines call DJAMP PRO's MySQL `localhost`, the block repeats them with `127.0.0.1`. For `localhost`, MySQL's own library ignores the port and connects to the usual MySQL of your Mac instead. Lines that name another server stay as they are.

A `.env` that is not an ordinary file, such as the one that 1Password provides, stays as it is. The project gets the variables all the same when DJAMP PRO starts it.

When the project stops, its databases keep running, because other projects may use them.

### Your own MySQL or Redis

The `.env` has the last word. If it names another server, the project keeps using that one, and DJAMP PRO starts and changes nothing. That can be a server on another port of this Mac, such as MySQL's usual 3306, or one on another computer. A name from Docker Compose, such as `DB_HOST=db`, counts too, although nothing answers to it outside Docker. The project's **Database** tab shows which server the project uses.

To use the one that DJAMP PRO runs, change the address in the `.env` to `127.0.0.1` with port `33069` for MySQL, or `6389` for Redis. This also works for a project that you added without a database. The server has its own data, so start the project once, which creates its database there. Then run **Migrate**, or copy your data:

```bash
"$(brew --prefix)/opt/mysql@8.4/bin/mysqldump" -h 127.0.0.1 -P 3306 -u root -p shop > ~/shop.sql
```

```bash
"$(brew --prefix)/opt/mysql@8.4/bin/mysql" -h 127.0.0.1 -P 33069 -u root shop < ~/shop.sql
```

A project that was added with PostgreSQL always uses the one that DJAMP PRO runs.

### MySQL in Django

Django talks to MySQL through the package `mysqlclient`, which is compiled on your Mac when it is installed. That needs Apple's Command Line Tools, so run `xcode-select --install` once. DJAMP PRO tells the compiler where to find MySQL.

### One Redis for all projects

All projects share one Redis. To keep their data apart, give each project a number of its own at the end of the address in its `.env`: `REDIS_URL=redis://127.0.0.1:6389/1` in one, `/2` in the next. There are 16 of them, from 0 to 15.

In the settings of a Django project, this uses Redis as the cache and for Celery:

```python
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.redis.RedisCache",
        "LOCATION": os.environ["REDIS_URL"],
    }
}
CELERY_BROKER_URL = os.environ["REDIS_URL"]
```

## Where the data is

Everything is in DJAMP PRO's data folder, `~/Library/Application Support/DJAMP PRO/`:

- `services/postgres`, `services/mysql`, `services/redis`, `services/qdrant`, `services/chroma`, `services/opensearch`: the databases
- `logs/database/`: one log per service. A log that reaches 10 MB is renamed to `<service>.log.1`, and a new one begins.

DJAMP PRO never deletes a data folder. To make a backup, quit DJAMP PRO and copy the folder.

### Versions

DJAMP PRO opens a PostgreSQL or MySQL data folder only with the version that created it, such as PostgreSQL 14 or MySQL 8.4. Updates within that version, such as 14.23 to 14.24, are fine. So:

- The version that created your data stays in use, even after you install a newer one.
- A second version gets a folder of its own, such as `services/postgres-18`, and starts empty. You choose the version on the page of the database, while it is stopped.
- If the version that created your data is no longer installed, DJAMP PRO says which one it needs instead of opening the data with another.

An installed version keeps working for as long as you like, but Homebrew stops offering old ones: PostgreSQL 14 can no longer be installed since November 2026. To take your databases along to version 18, copy them while the old version is running in DJAMP PRO:

```bash
"$(brew --prefix)/opt/postgresql@18/bin/pg_dumpall" -h 127.0.0.1 -p 54329 -f ~/databases.sql
```

Then stop PostgreSQL, choose version 18, start it, and load the copy:

```bash
"$(brew --prefix)/opt/postgresql@18/bin/psql" -h 127.0.0.1 -p 54329 -d postgres -f ~/databases.sql
```

It says that a role with your own name already exists, which is fine. The old databases stay in their folder, so you can go back.

### What is different from the defaults

- PostgreSQL databases use UTF-8, whatever language your Mac is set to.
- MySQL runs without a binary log and with a smaller redo log. An empty data folder takes about 120 MB instead of 190 MB. Your own `my.cnf` is not read.
- Redis loads the search, JSON, time series, and Bloom filter modules that Homebrew installs with it. Its `redis.conf` is written again at every start, so changes to it are lost.
- Qdrant sends no usage statistics, and does not answer requests from other websites. Its `config.yaml` is written again at every start.
- OpenSearch uses up to 1 GB of memory. By default it stops accepting data when the disk is 95% full, which on a laptop is common; here it does so when less than 500 MB are free. Its settings are in `services/opensearch/config` and are written again at every start.

## When something goes wrong

See [Database service won't start](TROUBLESHOOTING.md#5-database-service-wont-start).
