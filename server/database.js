import { createClient } from '@libsql/client';
import migrationStatements from './generated-migrations.mjs';

export async function migrate(client) {
  await client.execute('CREATE TABLE IF NOT EXISTS examlink_migrations (name TEXT PRIMARY KEY)');
  const existing = new Set((await client.execute('SELECT name FROM examlink_migrations')).rows.map(row=>row.name));
  if (migrationStatements.every(({file})=>existing.has(file))) return;
  const tx = await client.transaction('write');
  try {
    const installed = new Set((await tx.execute('SELECT name FROM examlink_migrations')).rows.map(row=>row.name));
    for (const {file,statements} of migrationStatements) {
      if (installed.has(file)) continue;
      for (const sql of statements) await tx.execute(sql);
      await tx.execute({sql:'INSERT INTO examlink_migrations(name) VALUES(?)',args:[file]});
    }
    await tx.commit();
  } finally {
    tx.close();
  }
}

export function adapt(client) {
  const result = data=>({results:data.rows,meta:{changes:data.rowsAffected}});
  const bind = (sql,args) => {
    const statement = {sql,args};
    return { statement,
      async first() { return (await client.execute(statement)).rows[0] ?? null; },
      async all() { return result(await client.execute(statement)); },
      async run() { return result(await client.execute(statement)); },
    };
  };
  return {
    prepare(sql) { return { bind:(...args)=>bind(sql,args) }; },
    async batch(statements) { return (await client.batch(statements.map(item=>item.statement),'write')).map(result); },
  };
}

let connection;
export function getDatabase() {
  if (!connection) {
    connection = (async()=>{
      const production = Boolean(process.env.VERCEL);
      const url = process.env.TURSO_DATABASE_URL || (!production && (process.env.EXAMLINK_LOCAL_DB || 'file:examlink.sqlite'));
      const authToken = process.env.TURSO_AUTH_TOKEN || process.env.TURSO_DATABASE_AUTH_TOKEN;
      if (!url || (production && (!authToken || !/^(libsql|https):\/\//.test(url)))) {
        throw Object.assign(new Error('Connect a Turso database in the Vercel project settings.'),{status:503});
      }
      const client = createClient({url,authToken});
      try {
        await migrate(client);
        return adapt(client);
      } catch (error) {
        client.close();
        throw error;
      }
    })().catch(error=>{connection=undefined;throw error;});
  }
  return connection;
}
