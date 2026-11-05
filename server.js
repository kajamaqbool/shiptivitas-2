import express from 'express';
import Database from 'better-sqlite3';

const app = express();

app.use(express.json());

// Allow requests from the React dev server (port 3000)
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', 'http://localhost:3000');
  res.header('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(200);
  next();
});

app.get('/', (req, res) => {
  return res.status(200).send({'message': 'SHIPTIVITY API. Read documentation to see API docs'});
});

// We are keeping one connection alive for the rest of the life application for simplicity
const db = new Database('./clients.db');

// Don't forget to close connection when server gets terminated
const closeDb = () => db.close();
process.on('SIGTERM', closeDb);
process.on('SIGINT', closeDb);

/**
 * Validate id input
 * @param {any} id
 */
const validateId = (id) => {
  if (Number.isNaN(id)) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid id provided.',
      'long_message': 'Id can only be integer.',
      },
    };
  }
  const client = db.prepare('select * from clients where id = ? limit 1').get(id);
  if (!client) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid id provided.',
      'long_message': 'Cannot find client with that id.',
      },
    };
  }
  return {
    valid: true,
  };
}

/**
 * Validate priority input
 * @param {any} priority
 */
const validatePriority = (priority) => {
  if (Number.isNaN(priority) || priority < 1) {
    return {
      valid: false,
      messageObj: {
      'message': 'Invalid priority provided.',
      'long_message': 'Priority can only be positive integer.',
      },
    };
  }
  return {
    valid: true,
  }
}

/**
 * Get all of the clients. Optional filter 'status'
 * GET /api/v1/clients?status={status} - list all clients, optional parameter status: 'backlog' | 'in-progress' | 'complete'
 */
app.get('/api/v1/clients', (req, res) => {
  const status = req.query.status;
  if (status) {
    // status can only be either 'backlog' | 'in-progress' | 'complete'
    if (status !== 'backlog' && status !== 'in-progress' && status !== 'complete') {
      return res.status(400).send({
        'message': 'Invalid status provided.',
        'long_message': 'Status can only be one of the following: [backlog | in-progress | complete].',
      });
    }
    const clients = db.prepare('select * from clients where status = ? order by priority').all(status);
    return res.status(200).send(clients);
  }
  const clients = db.prepare('select * from clients order by status, priority').all();
  return res.status(200).send(clients);
});

/**
 * Get a client based on the id provided.
 * GET /api/v1/clients/{client_id} - get client by id
 */
app.get('/api/v1/clients/:id', (req, res) => {
  const id = parseInt(req.params.id , 10);
  const { valid, messageObj } = validateId(id);
  if (!valid) {
    return res.status(400).send(messageObj);
  }
  return res.status(200).send(db.prepare('select * from clients where id = ?').get(id));
});

/**
 * Update client information based on the parameters provided.
 * When status is provided, the client status will be changed
 * When priority is provided, the client priority will be changed with the rest of the clients accordingly
 * Note that priority = 1 means it has the highest priority (should be on top of the swimlane).
 * No client on the same status should not have the same priority.
 * This API should return list of clients on success
 *
 * PUT /api/v1/clients/{client_id} - change the status of a client
 *    Data:
 *      status (optional): 'backlog' | 'in-progress' | 'complete',
 *      priority (optional): integer,
 *
 */
app.put('/api/v1/clients/:id', (req, res) => {
  const id = parseInt(req.params.id , 10);
  const { valid, messageObj } = validateId(id);
  if (!valid) {
    return res.status(400).send(messageObj);
  }

  let { status, priority } = req.body;
  let clients = db.prepare('select * from clients').all();
  const client = clients.find(client => client.id === id);

  /* ---------- Update code below ----------*/

  // Validate and coerce priority
  priority = parseInt(priority, 10);
  const { valid: priorityValid, messageObj: priorityMsg } = validatePriority(priority);
  if (!priorityValid) {
    return res.status(400).send(priorityMsg);
  }

  if (status && status !== client.status) {
    /**
     * Cross-lane move: the card is moving to a different status.
     *
     * Steps:
     *  1. Close the gap left in the old lane — decrement priorities of all
     *     cards in the old lane that came after the moved card.
     *  2. Make room in the new lane — increment priorities of all cards in
     *     the new lane that sit at or below the target priority.
     *  3. Place the moved card at its new status and priority.
     */

    // Validate new status value
    if (status !== 'backlog' && status !== 'in-progress' && status !== 'complete') {
      return res.status(400).send({
        'message': 'Invalid status provided.',
        'long_message': 'Status can only be one of the following: [backlog | in-progress | complete].',
      });
    }

    // 1. Close gap in old lane
    db.prepare(
      'UPDATE clients SET priority = priority - 1 WHERE status = ? AND priority > ?'
    ).run(client.status, client.priority);

    // 2. Make room in new lane
    db.prepare(
      'UPDATE clients SET priority = priority + 1 WHERE status = ? AND priority >= ?'
    ).run(status, priority);

    // 3. Move the card
    db.prepare(
      'UPDATE clients SET status = ?, priority = ? WHERE id = ?'
    ).run(status, priority, id);

  } else {
    /**
     * Same-lane reorder: the card stays in the same status but changes position.
     *
     * Steps:
     *  - If moving down (higher priority number): shift cards between old and
     *    new positions up by one (decrement their priority).
     *  - If moving up (lower priority number): shift cards between new and
     *    old positions down by one (increment their priority).
     *  - Then set the card's own priority to the new value.
     */

    const laneStatus = client.status;
    const oldPriority = client.priority;

    if (priority > oldPriority) {
      // Card moving down the lane — close the gap above
      db.prepare(
        'UPDATE clients SET priority = priority - 1 WHERE status = ? AND priority > ? AND priority <= ?'
      ).run(laneStatus, oldPriority, priority);
    } else if (priority < oldPriority) {
      // Card moving up the lane — make room above
      db.prepare(
        'UPDATE clients SET priority = priority + 1 WHERE status = ? AND priority >= ? AND priority < ?'
      ).run(laneStatus, priority, oldPriority);
    }
    // If priority === oldPriority, nothing to do

    db.prepare('UPDATE clients SET priority = ? WHERE id = ?').run(priority, id);
  }

  // Return the full updated client list
  clients = db.prepare('select * from clients order by status, priority').all();
  return res.status(200).send(clients);
});

app.listen(3001);
console.log('app running on port ', 3001);
