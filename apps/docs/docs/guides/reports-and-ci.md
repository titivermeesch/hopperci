---
title: Reports and CI
---

# Reports and CI

Hopper writes two kinds of report next to `result.json`:

- **JUnit XML**, which GitHub, GitLab, Jenkins, Azure DevOps and most CI systems read to show test results,
- **an HTML report**, one file with the whole run: the matrix, every test with its steps, the replay of what each
  bot saw (chat, opened windows as slot grids, events, logs), performance numbers, coverage and screenshots.

```bash
hopper test --reporter junit --reporter html
```

```text
  junit report: .hopper/runs/20261125125458-f97f6e/junit.xml
  html report: .hopper/runs/20261125125458-f97f6e/report.html
```

Give a path after a colon to write elsewhere: `--reporter junit:build/test-results/hopper.xml`.

To render a report for a run that already finished:

```bash
hopper report                                   # newest run, HTML
hopper report .hopper/runs/<id> --format junit --out hopper.xml
```

## The HTML report

The report is one self-contained file: Hopper inlines styles and screenshots, and the page makes no network
requests, so you can attach it to a CI run, mail it or open it offline. Failed tests open by default and show the failing
step, what Hopper saw instead and the screenshot of that moment. The report includes the last 200 lines of each
server log.

## The JUnit report

| JUnit | Hopper |
|---|---|
| `testsuite` | one server: platform and version, e.g. `paper-1.21.4` |
| `testcase` | one test. `classname` is `<server>.<test file>` |
| `failure` | a failed step, with the step list |
| `error` | a test that could not run, or a server that failed to start |
| `system-out` | the steps and the replay as text |
| `system-err` | the last 80 lines of the server log |
| properties | platform, version, server build, TPS and tick time, plus `flaky` and `attempts` per test |

A flaky test (failed, then passed on a retry) counts as passed and carries the property `flaky=true`.

## GitHub Actions

The Hopper action runs the tests on the GitHub runner, writes both reports to
`hopper-report/`, uploads them as the `hopper-report` artifact and adds a one-line summary to the job:

```yaml title=".github/workflows/hopper.yml"
name: hopper
on: [push, pull_request]
jobs:
  e2e:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      checks: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: 21 }
      - run: ./gradlew shadowJar
      - uses: hopperci/action@v1
        id: hopper
      - uses: dorny/test-reporter@v1
        if: always()
        with:
          name: Hopper
          path: ${{ steps.hopper.outputs.junit }}
          reporter: java-junit
```

The last step turns the JUnit file into a check with one entry per test. Any JUnit reporter action works.

## GitLab CI

```yaml title=".gitlab-ci.yml"
hopper:
  image: eclipse-temurin:21
  before_script:
    - apt-get update && apt-get install -y nodejs npm
  script:
    - ./gradlew shadowJar
    - npx hopperci test --reporter junit:hopper-junit.xml --reporter html:hopper-report.html
  artifacts:
    when: always
    paths: [hopper-report.html]
    reports:
      junit: hopper-junit.xml
```

GitLab shows the tests in the merge request and on the pipeline's Tests tab.

## Jenkins

```groovy title="Jenkinsfile"
pipeline {
  agent any
  stages {
    stage('e2e') {
      steps {
        sh './gradlew shadowJar'
        sh 'npx hopperci test --reporter junit:build/hopper/junit.xml --reporter html:build/hopper/report.html'
      }
    }
  }
  post {
    always {
      junit 'build/hopper/junit.xml'
      archiveArtifacts artifacts: 'build/hopper/report.html', allowEmptyArchive: true
    }
  }
}
```

The runner needs Node 22 or newer and either the JDKs your server versions use or Docker. See
[Versions and platforms](../config/versions.md#java-versions).
