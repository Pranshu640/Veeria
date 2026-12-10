# veeria: undefined-name check for one Python file (VEE-031).
# Reads the source on stdin and prints JSON: [[line, name], ...].
# Deliberately forgiving: a name bound anywhere in the file counts as defined,
# and a star import turns the check off, so it only reports real NameErrors.
import ast, builtins, json, sys

src = sys.stdin.read()
try:
    tree = ast.parse(src)
except SyntaxError:
    print("[]")
    sys.exit(0)

bound = set(dir(builtins)) | {
    "__name__", "__file__", "__doc__", "__builtins__", "__spec__", "__loader__",
    "__package__", "__path__", "__annotations__", "__dict__", "__class__",
    "__debug__", "__all__", "__version__", "reveal_type",
}
loads = []
for node in ast.walk(tree):
    if isinstance(node, ast.ImportFrom) and any(a.name == "*" for a in node.names):
        print("[]")
        sys.exit(0)
    if isinstance(node, ast.Name):
        if isinstance(node.ctx, ast.Load):
            loads.append((node.lineno, node.id))
        else:
            bound.add(node.id)
    elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        bound.add(node.name)
    elif isinstance(node, (ast.Import, ast.ImportFrom)):
        for a in node.names:
            bound.add((a.asname or a.name).split(".")[0])
    elif isinstance(node, ast.arg):
        bound.add(node.arg)
    elif isinstance(node, (ast.Global, ast.Nonlocal)):
        bound.update(node.names)
    elif isinstance(node, ast.ExceptHandler) and node.name:
        bound.add(node.name)
    elif hasattr(ast, "MatchAs") and isinstance(node, (ast.MatchAs, ast.MatchStar)) and node.name:
        bound.add(node.name)
    elif hasattr(ast, "MatchMapping") and isinstance(node, ast.MatchMapping) and node.rest:
        bound.add(node.rest)
    elif hasattr(ast, "TypeAlias") and isinstance(node, ast.TypeAlias):
        bound.add(node.name.id)
    elif hasattr(ast, "TypeVar") and isinstance(node, (ast.TypeVar, ast.ParamSpec, ast.TypeVarTuple)):
        bound.add(node.name)

seen = set()
out = []
for line, name in loads:
    if name not in bound and name not in seen:
        seen.add(name)
        out.append([line, name])
print(json.dumps(out))
