---
sidebar_position: 5
title: Databases and services
---

# Databases and services

If your plugin talks to MySQL, Redis or another server, start it next to the Minecraft server with `services:`.
Hopper runs each service in a container for every server version in the matrix, waits until it is ready, and
tells your plugin where to find it.

```yaml title="hopper.yml"
services:
  mysql:
    image: mysql:8.4
    env: { MYSQL_ROOT_PASSWORD: hopper, MYSQL_DATABASE: shop }
    port: 3306
    ready: "ready for connections.*port: 3306"
files:
  plugins/MyShop/config.yml:
    storage:
      type: mysql
      host: "{{services.mysql.host}}"
      port: "{{services.mysql.port}}"
      database: shop
      user: root
      password: hopper
```

| Field | Meaning |
|---|---|
| `image` | Docker image, with a tag |
| `env` | environment variables for the container |
| `port` | the port the service listens on inside the container |
| `ready` | regular expression on the container log that means "ready"; leave it out to wait until the port accepts connections |
| `command` | optional command for the container |
| `timeout` | seconds to wait for ready, default 120 |

## Addresses

Write `{{services.<name>.host}}` and `{{services.<name>.port}}` anywhere in a text file under `files:`. Hopper
fills in the real address when the server starts. When a quoted `"{{services.mysql.port}}"` is a whole YAML or
JSON value, Hopper writes it as a bare number.

The service address depends on how the server runs:

| Mode | Service address |
|---|---|
| local JDK or `--docker` | `127.0.0.1` and a random free port |
| `--sandbox` | the service name (`mysql`) on a private Docker network without internet |

Use the placeholders in your files instead of hard-coding `localhost:3306`.

## Logs

Hopper writes each service's log next to the server log, to `cells/<key>/services/<name>.log`.

## Examples

```yaml
services:
  redis:
    image: redis:7-alpine
    port: 6379
    ready: "Ready to accept connections"
  postgres:
    image: postgres:17
    env: { POSTGRES_PASSWORD: hopper, POSTGRES_DB: stats }
    port: 5432
    ready: "database system is ready to accept connections"
```

Services need Docker, even when the server itself runs on a local JDK.

## Checking the database

`expect.sql` runs a query against a MySQL, MariaDB or Postgres service and checks the rows. `sql` runs a statement,
for example to set up data before a test.

```yaml
- sql: { service: mysql, query: "delete from balances" }
- alice: /pay bob 20
- expect.sql:
    service: mysql
    query: "select coins from balances where name = ?"
    params: [bob]
    equals: [[20]]
```

| Field | Meaning |
|---|---|
| `service` | a name under `services:` |
| `query` | SQL; use `?` (MySQL) or `$1` (Postgres) for `params` |
| `equals` | the whole result, as a list of rows; values compare as text |
| `rows` | the number of rows |
| `contains` | some value contains this text |

Hopper logs in with the credentials from the service's `env`: `MYSQL_ROOT_PASSWORD` / `MYSQL_DATABASE` (or the
`MARIADB_` and `MYSQL_USER` variants) and `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB`. Override them
with `user`, `password` and `database` on the step. Player names in `params` get the same name suffix as
everywhere else in the test.
