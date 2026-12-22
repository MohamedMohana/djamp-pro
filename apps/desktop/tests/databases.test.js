import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messages } from '../src/i18n';
import { changesOf, draftOf } from '../src/utils/projectForm';
import { detailsSayMore, explainStart } from '../src/utils/startCause';

const project = {
  id: 'a',
  name: 'Shop',
  domain: 'shop.test',
  aliases: [],
  port: 8001,
  settingsModule: 'shop.settings',
  httpsEnabled: true,
  debug: true,
  database: { type: 'mysql', port: 33069, name: '', username: '', password: '' },
  cache: { type: 'none', port: 6389 },
};

const words = messages.en.notices;
const causes = words.startCauses;
const own = { managed: true, named: false };
const explain = (message, services = []) => explainStart(message, true, services, words);

// ------------------------------------------------- a start without its database

test('a database that is not there leads to its own page', () => {
  for (const [name, database] of [['PostgreSQL', 'postgres'], ['MySQL', 'mysql'], ['Redis', 'redis']]) {
    const message = `${name} is not installed.`;
    assert.deepEqual(explain(message), { text: causes.databaseMissing(name), database });
    assert.equal(detailsSayMore(message), false);
  }
});

test('a database that did not start leads to its own page, and the details say why', () => {
  const messagesOf = {
    postgres: ['PostgreSQL needs port 54329, which is used by redis-server.', 'psql: error: connection refused'],
    mysql: [
      'MySQL needs port 33069, which is used by postgres.',
      'The folder /Users/dev/mysql holds MySQL data, but not which version created it.',
      'The data folder was created by MySQL 8.0, which is not installed. Installed: 8.4.',
    ],
    redis: ['Redis stopped while it was starting. Bad file format reading the append only file'],
  };
  for (const [database, list] of Object.entries(messagesOf)) {
    for (const message of list) {
      const cause = explain(message);
      assert.equal(cause.database, database, message);
      assert.match(cause.text, /couldn’t start it/);
      assert.equal(detailsSayMore(message), true, message);
    }
  }
});

test('a database that could not be prepared leads to what the project asks for', () => {
  const cause = explain('MySQL is not ready for this project: its .env has a password for `root`.');
  assert.deepEqual(cause, { text: causes.databaseNotReady('MySQL'), fix: 'env' });
});

test('a server of the user that does not answer is named, with the way to the one of DJAMP PRO', () => {
  const mysql = { id: 'mysql', address: 'db:3306', managed: false, named: true };
  const redis = { id: 'redis', address: '127.0.0.1:6379', managed: false, named: true };
  const log = (line) => `Project failed to start. Recent logs:\nTraceback (most recent call last):\n${line}`;
  const expected = {
    mysql: { text: causes.serverSilent('MySQL', 'db:3306', '127.0.0.1:33069'), fix: 'env' },
    redis: { text: causes.serverSilent('Redis', '127.0.0.1:6379', '127.0.0.1:6389'), fix: 'env' },
  };
  for (const [id, line] of [
    ['mysql', `django.db.utils.OperationalError: (2003, "Can't connect to MySQL server on 'db:3306' (61)")`],
    ['mysql', `django.db.utils.OperationalError: (2005, "Unknown MySQL server host 'db' (8)")`],
    ['mysql', `pymysql.err.OperationalError: (2002, "Can't connect to local server through socket '/tmp/mysql.sock' (2)")`],
    ['redis', 'redis.exceptions.ConnectionError: Error 61 connecting to 127.0.0.1:6379. Connection refused.'],
    ['redis', 'kombu.exceptions.OperationalError: Error 8 connecting to redis:6379. nodename nor servname provided.'],
  ]) {
    assert.deepEqual(explain(log(line), [mysql, redis]), expected[id], line);
  }

  // DJAMP PRO's own answered before the project started, so the cause is another one.
  const line = `django.db.utils.OperationalError: (2003, "Can't connect to MySQL server on 'other' (61)")`;
  assert.deepEqual(explain(log(line), [{ id: 'mysql', address: '127.0.0.1:33069', ...own }]), { text: causes.other });
  // Other lines of a log may well mention a database.
  assert.deepEqual(explain(log("ModuleNotFoundError: No module named 'redis'"), [redis]), { text: causes.package('redis') });
});

// ---------------------------------------------------------- the switch for Redis

test('switching Redis on or off changes only that, and keeps its port', () => {
  const draft = draftOf(project);
  assert.equal(draft.redis, false);
  assert.deepEqual(changesOf(project, draft), {});
  assert.deepEqual(changesOf(project, { ...draft, redis: true }), { cache: { type: 'redis', port: 6389 } });

  const switched = { ...project, cache: { type: 'redis', port: 6389 } };
  assert.deepEqual(changesOf(switched, draftOf(switched)), {});
  assert.deepEqual(changesOf(switched, { ...draftOf(switched), redis: false }), { cache: { type: 'none', port: 6389 } });
});
