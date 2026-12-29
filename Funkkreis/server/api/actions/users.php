<?php
/**
 * Funkkreis – eigenes Profil.
 */

function api_users_list(): array
{
    require_user();
    return ['users' => users_payload(), 'online' => online_user_ids()];
}

/** Anzeigename und Info-Text ändern. */
function api_users_profile(): array
{
    $me = require_user();
    $in = input();
    $name = str_in($in, 'name', 64);
    if ($name === '') {
        fail('name', 'Bitte einen Anzeigenamen eingeben.');
    }
    q('UPDATE fk_users SET display_name = ?, about = ? WHERE id = ?', [$name, str_in($in, 'about', 190), $me['id']]);
    $u = user_payload(user_by_id($me['id']));
    emit(all_user_ids(), 'user', ['user' => $u]);
    return ['user' => $u];
}

/** Profilbild setzen (file_id) oder entfernen (0). */
function api_users_avatar(): array
{
    $me = require_user();
    $fileId = int_in(input(), 'file_id');
    if ($fileId) {
        $f = row("SELECT * FROM fk_files WHERE id = ? AND uploader_id = ? AND status = 'ready'", [$fileId, $me['id']]);
        if (!$f || $f['kind'] !== 'image' || $f['purpose'] !== 'avatar') {
            fail('avatar', 'Das Bild konnte nicht verwendet werden.');
        }
    }
    $old = (int) $me['avatar_file_id'];
    q('UPDATE fk_users SET avatar_file_id = ? WHERE id = ?', [$fileId ?: null, $me['id']]);
    if ($old && $old !== $fileId) {
        file_remove_if_unused($old);
    }
    $u = user_payload(user_by_id($me['id']));
    emit(all_user_ids(), 'user', ['user' => $u]);
    return ['user' => $u];
}
