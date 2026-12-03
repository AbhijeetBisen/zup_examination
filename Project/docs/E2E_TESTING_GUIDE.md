# SAMADHAN X — Manual End-to-End Testing Guide

## Prerequisites

1. Configure `Project/Website/backend/.env` (from `.env.example`) with your PostgreSQL credentials.
2. Run database migrations and seed data:
   ```bash
   cd Project/Website/backend
   npm run db:migrate
   npm run db:seed
   ```
3. Configure `Project/Website/frontend/.env` (from `.env.example`) with your Firebase project values and `VITE_BACKEND_URL=http://127.0.0.1:5000`.
4. Start the backend (`npm start` in `Project/Website/backend`) and frontend (`npm run dev` in `Project/Website/frontend`).

## End-to-End Verification Checklist

1. **Admin creates and publishes an examination**:
   - Sign in as Admin (`admin@samadhan.com`) → go to `/admin` → open the **Examinations** tab.
   - Create a new draft examination, click **Manage**, add at least one MCQ question, enroll a student email, and click **Publish** (and optionally **Start**).
2. **Student logs in and views eligible examinations**:
   - Sign in as Student (`shubh@gmail.com`) → go to `/student`.
   - Verify the published/active examination appears in the **Eligible Examinations** selector.
3. **Student completes verification & starts attempt**:
   - Click **Enter Selected Exam**, accept the privacy notice in Step 1, grant camera/mic, pass fullscreen/environment check in Step 2, complete 360° scan in Step 3, and verify Face ID in Step 4.
   - Verify the exam starts, server remaining time counts down, and `Connected` status badge is shown.
4. **Student answers questions & autosave**:
   - Show pen/copy to unlock the question options, select an answer, and verify the **Saved** indicator appears.
5. **Invigilator receives proctoring incident**:
   - Trigger a tab switch or window blur on the student tab.
   - On `/invigilator`, verify the alert appears in real time with `severity` and `incidentType`, and test **Confirm** / **Dismiss** review actions.
6. **Student submits the examination**:
   - Click **Submit Exam** and confirm.
   - Verify the **Examination Submitted Successfully** receipt displays the attempt ID, status (`submitted`), and graded score.
7. **Admin inspects attempt & submission**:
   - On `/admin` → **Examinations** → **Manage**, verify the student's submitted attempt and score appear.
8. **Backend restarts**:
   - Stop and restart the backend server (`npm start`).
9. **Persistence verification**:
   - Refresh `/admin` and `/invigilator` and verify examinations, submissions, and reviewed proctoring incidents remain stored.
