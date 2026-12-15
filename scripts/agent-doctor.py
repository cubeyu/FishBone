"""本机只读诊断。仅用 Python 3.11+ 标准库，不连接服务、不执行配置、不回显异常或私有名称。"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import tomllib
from collections import Counter

# 宿主输入均有边界。只向报告输出固定的公开角色、技能和工具名。
MAX_BYTES = 4 * 1024 * 1024
MAX_ENTRIES = 5000
PUBLIC_ROLES = set('''explore analyst planner architect debugger executor team-executor verifier code-reviewer
dependency-expert test-engineer designer writer git-master code-simplifier researcher critic vision scholastic
prometheus-strict-metis prometheus-strict-momus prometheus-strict-oracle'''.split())
CORE = set('''list_projects get_project_context get_skill_manifest list_tasks get_task get_task_field_guide
create_task update_task search_knowledge read_document create_inspiration propose_capture propose_close
get_proposal_status add_attachment'''.split())


def read(file):
    """只读有界普通文件；异常、特殊文件、读取时长度改变均返回空证据。"""
    try:
        info = file.stat()
        if stat.S_ISREG(info.st_mode) and info.st_size <= MAX_BYTES:
            with file.open('rb') as stream:
                data = stream.read(info.st_size + 1)
            if len(data) == info.st_size:
                return data.decode('utf-8')
    except (OSError, UnicodeError):
        pass
    return None


def config(file):
    """按 TOML 规范解析，损坏和缺失不等同于没有配置。"""
    try:
        text = read(file)
        return tomllib.loads(text) if text is not None else None
    except (ValueError, RecursionError):
        return None


def model_table(file):
    """从有明确表头的说明表按列取角色，重复声明视为不确定。"""
    roles, columns = {}, None
    for line in (read(file) or '').splitlines():
        if not line.strip().startswith('|'):
            columns = None
            continue
        cells = [cell.strip().strip('`') for cell in line.strip().strip('|').split('|')]
        headers = ['Role', 'Model', 'Reasoning Effort']
        if all(key in cells for key in headers):
            columns = [cells.index(key) for key in headers]
        elif columns and len(cells) > max(columns):
            role, model, effort = (cells[i] for i in columns)
            if re.fullmatch('[a-z][a-z0-9_-]*', role):
                roles[role] = None if role in roles else (model, effort)
    return roles


def models(codex, workspace, doc):
    """说明表与实际角色逐项比较；不把文档漂移诊断成运行失败。"""
    # 仅报告表格来源类别，不向外暴露本机路径、配置值或私有角色。
    source = 'provided' if doc else 'workspace'
    expected = model_table(Path(doc) if doc else workspace / 'AGENTS.md')
    if not doc and not expected:
        expected = model_table(codex / 'AGENTS.md')
        source = 'codex-home' if expected else 'unavailable'
    files = {file.stem: file for file in (codex / 'agents').glob('*.toml')}
    details = []
    for index, role in enumerate(sorted(files.keys() | expected.keys()), 1):
        record = (config(files[role]) or {}) if role in files else {}
        actual = record.get('model'), record.get('model_reasoning_effort')
        state = 'missing-role-file' if role not in files else 'unknown'
        if expected.get(role) and all(isinstance(value, str) and value for value in actual):
            state = 'matched' if actual == expected[role] else 'drift'
        # 分开标记模型与推理强度差异，避免因文档过期而误改实际推理档位。
        fields = [key for key, a, b in zip(('model', 'effort'), actual, expected[role]) if a != b] if state == 'drift' else []
        details.append(dict(role=role if role in PUBLIC_ROLES else f'role-{index}', state=state, fields=fields))
    counts = Counter(row['state'] for row in details)
    unknown = counts['unknown'] + counts['missing-role-file']
    status = 'warning' if counts['drift'] else 'unknown' if unknown or not details else 'ok'
    return dict(code='models', source=source, status=status, matched=counts['matched'], drift=counts['drift'], unknown=unknown, details=details)


def mcp_config(codex):
    """只提取 FishBone 注册和开关状态，绝不向诊断报告复制服务配置。"""
    data = config(codex / 'config.toml')
    servers = data.get('mcp_servers', {}) if data is not None else None
    state, status = 'unreadable-or-unsupported', 'unknown'
    if isinstance(servers, dict):
        found = [value for name, value in servers.items() if name.lower() == 'fishbone']
        if not found:
            state, status = 'not-configured', 'warning'
        elif len(found) != 1:
            state = 'ambiguous'
        elif isinstance(found[0], dict):
            if 'enabled' not in found[0]:
                state, status = 'enabled-by-default', 'ok'
            elif isinstance(found[0]['enabled'], bool):
                state, status = ('enabled', 'ok') if found[0]['enabled'] else ('disabled', 'warning')
            else:
                state = 'invalid-enabled'
    return dict(code='mcp-config', status=status, state=state)


def snapshot(file):
    """只接受用户提供的脱敏 JSON，支持标准结果和单一文本内容；错误回执不作能力依据。"""
    try:
        data = json.loads(read(Path(file))) if file else None
        for key in ['result', 'structuredContent']:
            if not isinstance(data, dict) or data.get('error') or data.get('isError'):
                return {}
            data = data.get(key, data)
        if 'content' in data:
            item, = data['content']
            data = json.loads(item['text']) if item.get('type') == 'text' else {}
        if isinstance(data, dict) and not data.get('error') and not data.get('isError'):
            return data
    except (TypeError, ValueError, KeyError, AttributeError, RecursionError):
        pass
    return {}


def skill_info(file):
    """只认入口头部的简单名称和整数版本；指纹以原始全文为准。"""
    text = read(file)
    if text is None:
        return None
    front = re.match(r'^---\r?\n(.*?)\r?\n---(?:\r?\n|$)', text, re.S)
    fields = dict(re.findall(r'^([\w-]+):[ \t]*[\'\"]?([\w-]+)[\'\"]?\s*$', front[1], re.M)) if front else {}
    version = fields.get('version', '')
    return dict(name=fields.get('name', file.parent.name), version=int(version) if re.fullmatch('[0-9]{1,10}', version) else None,
                sha256=hashlib.sha256(text.encode()).hexdigest())


def skills(roots):
    """扫描宿主技能入口，不进入已识别技能的内部目录；设备号和 inode 区分同源别名与独立副本。"""
    unique, entries, partial, visited = {}, 0, False, 0
    pending = [(host, root, 0, set()) for host, root in roots.items() if root.exists()]
    while pending and visited < MAX_ENTRIES:
        host, directory, depth, ancestors = pending.pop()
        visited += 1
        try:
            real = directory.resolve(strict=True)
            if real in ancestors or depth > 5:
                partial = True
                continue
            file = directory / 'SKILL.md'
            if file.exists():
                info = file.stat()
                identity = info.st_dev, info.st_ino
                if identity not in unique:
                    item = skill_info(file)
                    if item is None:
                        partial = True
                        continue
                    unique[identity] = dict(item, hosts=set(), directories=set())
                unique[identity]['hosts'].add(host)
                # 硬链接可能共用正文但使用不同安装记录，不能只看第一个入口。
                if unique[identity]['name'] == 'fishbone-skills':
                    unique[identity]['directories'].add(real)
                entries += 1
                continue
            for child in directory.iterdir():
                if len(pending) + visited >= MAX_ENTRIES:
                    partial = True
                    break
                if (not child.name.startswith('.') or child.name == '.system') and child.is_dir():
                    pending.append((host, child, depth + 1, ancestors | {real}))
        except (OSError, RuntimeError):
            partial = True
    counts = Counter(item['name'] for item in unique.values())
    # 独立安装并不意味着内容冲突；只输出变体数量，不输出原文和指纹。
    variants = {}
    for entry in unique.values():
        variants.setdefault(entry['name'], set()).add(entry['sha256'])
    details = [dict(skill=name if name == 'fishbone-skills' else f'skill-{i}', files=counts[name], variants=len(variants[name]))
               for i, name in enumerate(sorted(name for name, n in counts.items() if n > 1), 1)]
    report = dict(code='skill-duplicates', status='warning' if details else 'unknown' if partial else 'ok',
                  entries=entries, uniqueFiles=len(unique), aliases=entries-len(unique), copies=len(unique)-len(counts),
                  partial=partial, details=details)
    return report, unique.values()


def skill_targets(file, bundle=None):
    """校验清单内容；仅开发版要求同时核对磁盘入口，返回按技能名称索引的比对基准。"""
    records = snapshot(file).get('skills')
    targets = {}
    for row in records if isinstance(records, list) else []:
        name = row.get('name') if isinstance(row, dict) else None
        if (not isinstance(name, str) or not re.fullmatch('[a-zA-Z0-9_-]+', name) or name in targets
                or type(row.get('version')) is not int or row['version'] < 1
                or not re.fullmatch('[a-fA-F0-9]{64}', str(row.get('sha256')))):
            targets.clear()
            break
        target = dict(name=name, version=row['version'], sha256=row['sha256'].lower())
        if bundle and skill_info(bundle / name / 'SKILL.md') != target:
            targets.clear()
            break
        targets[name] = target
    return targets


def receipt_state(directory, item):
    """仅判断安装记录与本地入口的一致性，不用记录推断运行版或授予写入权限。"""
    file = directory / '.fishbone-skill.json'
    try:
        if file.is_symlink():
            return 'unknown', None
        if not file.exists():
            return 'missing', None
        record = json.loads(read(file))
        if not isinstance(record, dict) or record.get('skill') != item['name']:
            return 'unknown', None
        version = record.get('version')  # 限制为正整数，不能回显任意记录内容。
        if type(version) is not int or not 0 < version <= 9999999999:
            return 'unknown', None
        matched = version == item['version'] and record.get('sha256') == item['sha256']
        return ('matched' if matched else 'mismatch'), version
    except (OSError, ValueError, TypeError, RecursionError):
        return 'unknown', None


def versions(workspace, installed, manifest, partial):
    """明确区分用户给出的运行版快照和开发版清单；坏快照不能回退为工作区版本。"""
    bundle = workspace / 'desktop-client' / 'skills'
    development = skill_targets(bundle / 'manifest.json', bundle)
    targets = skill_targets(manifest) if manifest else development
    details = []  # 仅展示公开技能的固定宿主代号、版本和记录状态。
    counts = dict(current=0, outdated=0, ahead=0, different=0, unknown=0)
    for item in installed:
        target = targets.get(item['name'])
        if not target and item['name'] != 'fishbone-skills':
            continue
        state = 'unknown'
        if target and item['version'] is not None:
            if item['version'] != target['version']:
                state = 'outdated' if item['version'] < target['version'] else 'ahead'
            else:
                state = 'current' if item['sha256'] == target['sha256'] else 'different'
        counts[state] += 1
        if item['name'] == 'fishbone-skills':
            receipts = {receipt_state(directory, item) for directory in item['directories']}
            receipt, version = next(iter(receipts)) if len(receipts) == 1 else ('mixed', None)
            details.append(dict(hosts=sorted(item['hosts']), version=item['version'], state=state,
                                receipt=receipt, receiptVersion=version))
    status = 'ok' if counts['current'] and not counts['unknown'] and not partial else 'unknown'
    if counts['outdated'] or counts['ahead'] or counts['different']:
        status = 'warning'
    return dict(code='skill-versions', status=status, source='provided-snapshot' if manifest else 'workspace-bundle',
                workspaceVersion=development.get('fishbone-skills', {}).get('version'),
                snapshotVersion=targets.get('fishbone-skills', {}).get('version') if manifest else None,
                details=sorted(details, key=lambda row: row['hosts']), **counts)


def capabilities(file, profile):
    """按实际提供的工具清单判断能力；未提供、未翻完或未知档位时不能断言缺失。"""
    data = snapshot(file)
    tools = data.get('tools')
    valid = isinstance(tools, list) and all(isinstance(t, dict) and isinstance(t.get('name'), str) for t in tools)
    names = {t['name'] for t in tools} if valid else set()
    complete = valid and not data.get('nextCursor')
    for code, name in [('tool-project-context', 'get_project_context'), ('tool-batch-update', 'batch_update_tasks')]:
        status = 'ok' if name in names else 'warning' if complete else 'unknown'
        if name == 'batch_update_tasks' and profile == 'core':
            status = 'not-applicable'
        elif name == 'batch_update_tasks' and not profile and name not in names:
            status = 'unknown'
        yield dict(code=code, status=status)
    missing = sorted(CORE - names)
    yield dict(code='tool-core-capabilities', status='ok' if not missing else 'warning' if complete else 'unknown',
               missing=missing if complete else [], complete=complete)


def diagnose(args):
    """仅接收显式键值参数，禁止错误消息回显传入的路径或其它内容。"""
    allowed = {'--home', '--codex-home', '--workspace', '--agents-doc', '--tools-list', '--manifest', '--profile'}
    options = dict(zip(args[::2], args[1::2], strict=True))
    if (len(options)*2 != len(args) or options.keys() - allowed or options.get('--profile') not in (None, 'core', 'full')
            or any(not value or value.startswith('--') for value in options.values())):
        raise ValueError()
    home = Path(options.get('--home') or Path.home())
    codex = Path(options.get('--codex-home') or ('--home' not in options and os.getenv('CODEX_HOME')) or home / '.codex')
    workspace = Path(options.get('--workspace') or Path(__file__).resolve().parents[2])
    # 宿主代号与桌面端一致，不把私有目录带到报告里。
    roots = {'codex': codex / 'skills', 'agents': home / '.agents/skills', 'claude-code': home / '.claude/skills',
             'cursor': home / '.cursor/skills', 'project-agents': workspace / '.agents/skills',
             'project-codex': workspace / '.codex/skills'}
    duplicate, installed = skills(roots)
    checks = [models(codex, workspace, options.get('--agents-doc')), mcp_config(codex), duplicate,
              versions(workspace, installed, options.get('--manifest'), duplicate['partial']),
              *capabilities(options.get('--tools-list'), options.get('--profile'))]
    return dict(schemaVersion=1, status='complete', scope='local-read-only', checks=checks,
                limits=['codex-registration-only', 'runtime-health-unknown', 'snapshot-freshness-unknown', 'bounded-skill-scan'])


if __name__ == '__main__':
    try:
        print(json.dumps(diagnose(sys.argv[1:]), indent=2))
    except Exception:
        print(json.dumps(dict(schemaVersion=1, status='error', code='invalid-input-or-inspection-failed')))
        sys.exit(2)
