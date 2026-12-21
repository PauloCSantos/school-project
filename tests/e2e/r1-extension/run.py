#!/usr/bin/env python3
"""R1 extension E2E through real HTTP and the configured Playwright CLI."""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import subprocess
import sys
import urllib.error
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--api', default='http://localhost:3003')
    parser.add_argument('--spa', default='http://localhost:4200')
    parser.add_argument('--docs', default='http://127.0.0.1:8775')
    parser.add_argument('--output', type=Path, default=ROOT / 'tmp/r1-extension-e2e')
    parser.add_argument('--session', default='r1-extension-e2e')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / 'result.json').unlink(missing_ok=True)
    checks = []
    tag = uuid.uuid4().hex[:10]
    password = 'SyntheticR1!2026'

    def check(name, condition):
        if not condition:
            raise AssertionError(name)
        checks.append(name)

    def call(method, path, body=None, token=None, expected=200, headers=None):
        options = {'Content-Type': 'application/json', 'Origin': args.spa}
        options.update(headers or {})
        if token:
            options['Authorization'] = 'Bearer ' + token
        req = urllib.request.Request(args.api + path, data=None if body is None else json.dumps(body).encode(), headers=options, method=method)
        try:
            response = urllib.request.urlopen(req, timeout=30)
        except urllib.error.HTTPError as exc:
            response = exc
        raw = response.read()
        try:
            data = json.loads(raw) if raw else None
        except json.JSONDecodeError as error:
            raise RuntimeError(f'{method} {path} returned HTTP {response.status} with a non-JSON body: {raw[:180]!r}') from error
        if response.status != expected:
            raise AssertionError(f'{method} {path.split(chr(63))[0]}: expected {expected}, received {response.status}: {data}')
        check(f'{method} {path.split(chr(63))[0]} => {expected}', True)
        return data

    def organization(label):
        email = f'r1-{tag}-{label}@example.test'
        cnpj = str(int(uuid.uuid4().hex, 16))[:14]
        reg = call('POST', '/registerTenant', {'email': email, 'password': password, 'role': 'master', 'cnpj': cnpj}, expected=201)
        check('onboarding has no access token', 'accessToken' not in reg)
        session = call('POST', '/api/v1/auth/sessions', {'email': email, 'password': password, 'organizationId': reg['masterId'], 'role': 'master'}, expected=201)
        return {'email': email, 'organizationId': reg['masterId'], 'token': session['accessToken']}

    def create(path, body, token):
        return call('POST', '/api/v1/' + path, body, token, 201, {'Idempotency-Key': str(uuid.uuid4())})['data']

    a, b = organization('a'), organization('b')
    people = {}
    for label, role in [('teacher', 'teacher'), ('student', 'student'), ('colleague', 'student'), ('worker', 'worker')]:
        email = f'r1-{tag}-{label}@example.test'
        profiles = {
            'teacher': {'graduation': 'Licenciatura', 'academicDegrees': 'Professor', 'salary': {'salary': 3000}},
            'student': {'paymentYear': 1200},
            'worker': {'salary': {'salary': 1800}},
        }
        registration = call('POST', '/user-' + role, {
            'creationMode': 'complete',
            'email': email,
            'initialPassword': password,
            'name': {'firstName': {'teacher': 'Professor', 'student': 'Aluno', 'colleague': 'Colega', 'worker': 'Colaborador'}[label], 'lastName': 'Sintetico'},
            'birthday': '1990-01-01',
            'address': {'street': 'Rua Sintetica', 'avenue': 'Centro', 'city': 'Campinas', 'zip': '13000000', 'number': 10, 'state': 'SP'},
            **profiles[role],
        }, a['token'], 201, {'Idempotency-Key': str(uuid.uuid4())})
        people[label] = {**registration, 'email': email}
    teacher, student, colleague = [people[k]['profileId'] for k in ['teacher', 'student', 'colleague']]
    subject = create('subjects', {'name': 'Disciplina ' + tag, 'description': 'Fixture sintetica E2E'}, a['token'])
    curriculum = create('curricula', {'name': 'Curriculo ' + tag, 'yearsToComplete': 2, 'subjectIds': [subject['id']]}, a['token'])
    today = dt.datetime.now(dt.timezone.utc).date()
    occurred = today - dt.timedelta(days=today.weekday())
    tomorrow = today + dt.timedelta(days=2)
    lesson = create('lessons', {'name': 'Aula ' + tag, 'durationMinutes': 60, 'semester': 1 if today.month < 7 else 2, 'teacherId': teacher, 'subjectId': subject['id'], 'studentIds': [student, colleague], 'meetings': [{'weekday': 'monday', 'startTime': '08:00'}]}, a['token'])
    schedule = create('schedules', {'studentId': student, 'curriculumId': curriculum['id'], 'lessonIds': [lesson['id']]}, a['token'])
    evaluation = create('evaluations', {'teacherId': teacher, 'lessonId': lesson['id'], 'type': 'Prova ' + tag, 'maxScore': 10}, a['token'])
    grade = create('grades', {'evaluationId': evaluation['id'], 'studentId': student, 'score': 8}, a['token'])
    other_attendance = create('attendance-occurrences', {'lessonId': lesson['id'], 'studentId': colleague, 'occurredOn': str(occurred), 'weekday': 'monday', 'startTime': '08:00', 'present': True}, a['token'])
    event = create('events', {'name': 'Evento ' + tag, 'occurredOn': str(tomorrow), 'weekday': tomorrow.strftime('%A').lower(), 'startTime': '10:00', 'type': 'Reuniao', 'place': 'Auditorio sintetico'}, a['token'])
    for kind, resource in [('subjects', subject), ('lessons', lesson), ('schedules', schedule), ('evaluations', evaluation), ('grades', grade), ('attendance-occurrences', other_attendance), ('events', event)]:
        call('GET', f'/api/v1/{kind}/{resource["id"]}', token=b['token'], expected=404)
    call('GET', '/api/v1/lessons', expected=401)
    worker = call('POST', '/api/v1/auth/sessions', {'email': people['worker']['email'], 'password': password, 'organizationId': a['organizationId'], 'role': 'worker'}, expected=201)
    call('POST', '/api/v1/subjects', {'name': 'Forbidden', 'description': ''}, worker['accessToken'], 403, {'Idempotency-Key': str(uuid.uuid4())})
    call('PATCH', '/api/v1/lessons/' + lesson['id'], {'name': 'Stale write'}, a['token'], 409, {'If-Match': '"9999"', 'Content-Type': 'application/merge-patch+json'})
    unchanged = call('GET', '/api/v1/lessons/' + lesson['id'], token=a['token'])['data']
    check('refused stale mutation leaves lesson unchanged', unchanged == lesson)
    fixture = {'spa': args.spa, 'api': args.api, 'docs': args.docs, 'tag': tag, 'password': password, 'a': a, 'b': b, 'people': people, 'subject': subject, 'curriculum': curriculum, 'lesson': lesson, 'schedule': schedule, 'evaluation': evaluation, 'grade': grade, 'otherAttendance': other_attendance, 'event': event, 'occurredOn': str(occurred), 'futureDate': str(tomorrow), 'futureWeekday': tomorrow.strftime('%A').lower(), 'output': str(args.output), 'uiEmail': f'r1-{tag}-ui@example.test', 'uiCnpj': str(int(uuid.uuid4().hex, 16))[:14]}
    cli = os.environ.get('PRODUCT_WORKFLOW_PLAYWRIGHT_CLI', '/tmp/product-workflow-tools/browser/node_modules/.bin/playwright-cli')

    def invoke(*command, timeout=180):
        completed = subprocess.run([cli, '-s=' + args.session, *command], cwd=ROOT, text=True, capture_output=True, timeout=timeout)
        output = completed.stdout + completed.stderr
        for secret in [password, a['token'], b['token']]:
            output = output.replace(secret, '[REDACTED]')
        if completed.returncode or '### Error' in output:
            raise RuntimeError(f'CLI {command[0]} failed: {output}')
        return output

    browser_results = []
    try:
        invoke('open', args.spa + '/login', '--config=' + str(ROOT / '.playwright/cli.config.json'))
        for filename in ['01-journeys.js', '02-attendance.js', '03-scope.js', '04-visual.js', '05-swagger.js']:
            code = (HERE / filename).read_text().replace('__FIXTURE__', json.dumps(fixture, ensure_ascii=False))
            try:
                output = invoke('run-code', code)
            except RuntimeError as error:
                raise RuntimeError(f'{filename}: {error}') from error
            (args.output / (filename + '.log')).write_text(output)
            marker = '### Result\n'
            line = output.split(marker, 1)[1].split('\n### ', 1)[0].strip() if marker in output else None
            if line is None:
                raise RuntimeError(f'{filename}: no assertion result returned: {output}')
            browser_results.append(json.loads(line))
        result = {'status': 'passed', 'fixtureChecks': checks, 'browser': browser_results, 'date': str(today), 'limits': 'Synthetic ephemeral data; representative journeys. No mocks/intercepts. Visual matrix and Swagger are separate release checks.'}
        (args.output / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2))
        print(json.dumps({'status': 'passed', 'httpChecks': len(checks), 'browserChecks': sum(len(x['checks']) for x in browser_results), 'output': str(args.output)}, ensure_ascii=False))
    finally:
        invoke('close', timeout=30)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
