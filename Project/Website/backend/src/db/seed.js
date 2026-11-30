require('dotenv').config();
const { getClient, closePool } = require('./pool');

async function runSeed() {
  const client = await getClient();
  try {
    await client.query('BEGIN');

    // 1. Seed default users
    const users = [
      { name: 'Shubh', email: 'shubh@gmail.com', role: 'student' },
      { name: 'Harsh', email: 'harsh@gmail.com', role: 'invigilator' },
      { name: 'Admin', email: 'admin@samadhan.com', role: 'admin' }
    ];

    for (const u of users) {
      await client.query(
        `INSERT INTO users (name, email, role, status)
         VALUES ($1, $2, $3, 'active')
         ON CONFLICT (email) DO NOTHING`,
        [u.name, u.email, u.role]
      );
    }

    // 2. Seed examination centers (matching frontend Center 1-6)
    const centers = [
      { id: 1, name: 'Center 1 (Live - Hall 3)', location: 'Local Campus', expected: 80 },
      { id: 2, name: 'Mumbai Central - Block B', location: 'Mumbai', expected: 80 },
      { id: 3, name: 'Delhi Tech Arena - Hall 1', location: 'New Delhi', expected: 90 },
      { id: 4, name: 'Bangalore Cyberspace - Lab 3', location: 'Bengaluru', expected: 70 },
      { id: 5, name: 'Chennai Network Hub', location: 'Chennai', expected: 80 },
      { id: 6, name: 'Kolkata Exam Space - Block A', location: 'Kolkata', expected: 100 }
    ];

    for (const c of centers) {
      await client.query(
        `INSERT INTO examination_centers (id, name, location, expected_count, status)
         VALUES ($1, $2, $3, $4, 'active')
         ON CONFLICT (id) DO NOTHING`,
        [c.id, c.name, c.location, c.expected]
      );
    }
    await client.query(`SELECT setval(pg_get_serial_sequence('examination_centers', 'id'), COALESCE((SELECT MAX(id) FROM examination_centers), 1))`);

    // 3. Seed sample examination & questions (idempotent by title check)
    const existingExam = await client.query(
      `SELECT id FROM examinations WHERE title = $1 LIMIT 1`,
      ['Advanced Algorithms']
    );

    let examId;
    if (existingExam.rows.length === 0) {
      const adminRes = await client.query(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`);
      const adminId = adminRes.rows[0]?.id || null;

      const examRes = await client.query(
        `INSERT INTO examinations (title, description, duration_minutes, status, created_by)
         VALUES ($1, $2, $3, 'active', $4)
         RETURNING id`,
        [
          'Advanced Algorithms',
          'Core algorithms, data structures, and complexity analysis.',
          180,
          adminId
        ]
      );
      examId = examRes.rows[0].id;

      // Enroll seeded student in the sample examination
      const studentRes = await client.query(`SELECT id FROM users WHERE email = 'shubh@gmail.com' LIMIT 1`);
      if (studentRes.rows[0]?.id) {
        await client.query(
          `INSERT INTO examination_enrollments (examination_id, student_id, center_id, status)
           VALUES ($1, $2, 1, 'enrolled')
           ON CONFLICT (examination_id, student_id) DO NOTHING`,
          [examId, studentRes.rows[0].id]
        );
      }

      const questions = [
        {
          text: 'Which of the following sorting algorithms has the best average-case time complexity?',
          options: ['Quick Sort', 'Bubble Sort', 'Insertion Sort', 'Selection Sort'],
          correct: 'Quick Sort',
          order: 1
        },
        {
          text: 'In a binary search tree, which traversal visits the nodes in sorted order?',
          options: ['Pre-order', 'In-order', 'Post-order', 'Level-order'],
          correct: 'In-order',
          order: 2
        },
        {
          text: 'What is the time complexity of searching an element in a hash table with perfect hashing?',
          options: ['O(1)', 'O(n)', 'O(log n)', 'O(n log n)'],
          correct: 'O(1)',
          order: 3
        },
        {
          text: 'Which data structure is typically used to implement recursion?',
          options: ['Queue', 'Stack', 'Linked List', 'Tree'],
          correct: 'Stack',
          order: 4
        },
        {
          text: 'What is the maximum number of edges in a bipartite graph with n vertices?',
          options: ['n^2 / 4', 'n^2 / 2', 'n(n-1) / 2', 'n - 1'],
          correct: 'n^2 / 4',
          order: 5
        }
      ];

      for (const q of questions) {
        await client.query(
          `INSERT INTO questions (examination_id, question_text, question_type, marks, options, correct_answer, order_index)
           VALUES ($1, $2, 'mcq', 4, $3::jsonb, $4, $5)`,
          [examId, q.text, JSON.stringify(q.options), q.correct, q.order]
        );
      }
    }

    // 4. Seed default platform runtime state
    await client.query(
      `INSERT INTO platform_state (key, value)
       VALUES ('active_center_id', '1'::jsonb)
       ON CONFLICT (key) DO NOTHING`
    );
    await client.query(
      `INSERT INTO platform_state (key, value)
       VALUES ('exam_state', $1::jsonb)
       ON CONFLICT (key) DO NOTHING`,
      [
        JSON.stringify({
          isStarted: false,
          startTime: null,
          durationMs: 3 * 60 * 60 * 1000,
          paperText: null
        })
      ]
    );

    await client.query('COMMIT');
    console.log('Database seeded successfully.');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

if (require.main === module) {
  runSeed()
    .then(async () => {
      await closePool();
    })
    .catch(async (err) => {
      console.error('Seed failed:', err.message);
      await closePool();
      process.exit(1);
    });
}

module.exports = { runSeed };
