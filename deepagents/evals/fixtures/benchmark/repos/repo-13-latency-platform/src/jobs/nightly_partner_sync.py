from src.services.partner_import import import_partner_patients


def run(db, sftp, settings):
    for clinic in settings.partner_clinics:
        for name in sftp.list(clinic.inbox):
            import_partner_patients(db, clinic.id, sftp.read(name))
            sftp.archive(name)
