---
sidebar_position: 6
title: Shop on MySQL
---

# Shop on MySQL

The shop plugin with its balances in a MySQL container.

The project is in the `examples/shop-mysql` folder of the Hopper repository.

## What it shows

- A `services:` container that starts before the server
- `{{services.mysql.host}}` placeholders in the plugin config
- `expect.sql` and `sql` steps

## Config

```yaml title="hopper.yml"
name: ExampleShop on MySQL
server:
  platform: paper
  version: "1.21.4"
plugin: plugin.jar
build: cp ../shop-plugin/build/libs/ExampleShop.jar plugin.jar
services:
  mysql:
    image: mysql:8.4
    env: { MYSQL_ROOT_PASSWORD: hopper, MYSQL_DATABASE: shop }
    port: 3306
    ready: "ready for connections.*port: 3306"
files:
  plugins/ExampleShop/config.yml:
    storage:
      type: mysql
      host: "{{services.mysql.host}}"
      port: "{{services.mysql.port}}"
      database: shop
      user: root
      password: hopper
tests: hopper/tests
```

## A test

```yaml title="hopper/tests/sql.yml"
name: a payment is written to the database
players: [alice, bob]
steps:
  - sql: { service: mysql, query: "delete from balances" }
  - console: eco set alice 30
  - console: eco set bob 0
  - alice: /pay bob 20
  - expect.chat: { player: alice, equals: "paid" }
  # The plugin saves every balance it holds, so players from earlier tests come back after the delete.
  - expect.sql: { service: mysql, query: "select amount from balances where amount in (10, 20) order by amount", equals: [[10], [20]] }
  - expect.sql: { service: mysql, query: "select count(*) from balances where amount between ? and ?", params: [15, 25], equals: [[1]] }
  - expect.sql: { service: mysql, query: "select uuid from balances where amount in (10, 20)", rows: 2 }
```

## Run it

```bash
cd examples/shop-mysql
hopper test
```

## What to expect

The tests pass. Hopper writes the MySQL log next to the server log.
