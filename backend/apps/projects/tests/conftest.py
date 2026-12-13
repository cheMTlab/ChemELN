import pytest

from apps.eln.models import Experiment, Notebook, NotebookVisibility, Project
from apps.orgs.models import ResearchGroup
from apps.projects.models import ProjectMember


@pytest.fixture
def world(make_user, member_of, group):
    """One group with two projects (A has members, B has none yet), one other group."""
    other = ResearchGroup.objects.create(department=group.department, name="Other Lab")
    people = {
        "admin": make_user("admin@example.org", is_staff=True),
        "pi": make_user("pi@example.org", initials="PI"),
        "postdoc": make_user("postdoc@example.org", initials="PD"),
        "phd": make_user("phd@example.org", initials="PH"),
        "student": make_user("student@example.org", initials="ST"),
        "labmanager": make_user("lm@example.org", initials="LM"),
        "technician": make_user("tech@example.org"),
        "it": make_user("it@example.org"),
        "outsider": make_user("out@example.org", initials="OU"),
    }
    for key, role in [
        ("pi", "pi"),
        ("postdoc", "postdoc"),
        ("phd", "phd"),
        ("student", "student"),
        ("labmanager", "phd"),
        ("technician", "technician"),
        ("it", "it"),
    ]:
        member_of(people[key], role)
    member_of(people["outsider"], "pi", other)
    a = Project.objects.create(group=group, name="A")
    b = Project.objects.create(group=group, name="B")
    c = Project.objects.create(group=other, name="C")
    ProjectMember.objects.create(project=a, user=people["postdoc"])
    ProjectMember.objects.create(project=a, user=people["student"], supervisor=people["postdoc"])

    def book(user, prefix, visibility=NotebookVisibility.GROUP):
        return Notebook.objects.create(
            group=group, owner=user, title=f"{prefix} book", prefix=prefix, visibility=visibility
        )

    pd_book = book(people["postdoc"], "PD")
    ph_book = book(people["phd"], "PH")
    exps = {
        "a": Experiment.objects.create(
            group=group, owner=people["postdoc"], notebook=pd_book, project=a, title="in A"
        ),
        "b": Experiment.objects.create(
            group=group, owner=people["phd"], notebook=ph_book, project=b, title="in B"
        ),
    }
    return {"people": people, "a": a, "b": b, "c": c, "group": group, "exps": exps}
